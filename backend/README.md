# AI Governance Hub — backend (vertical slice MVP 1)

API REST multi-tenant per il registro degli **impieghi** di AI (raggruppabili per applicativo), obblighi calcolati dal
catalogo `../docs/analisi/tassonomia.json` per categoria AI Act e ruolo, catena requisito → controllo → evidenza → decisione,
motore di workflow con gate, presidi attivabili per tenant, attività e decisioni, dashboard con governance score calcolato
e registro append-only.

Stack: Node 24.7+ (come in `package.json`), TypeScript, Fastify 5, PostgreSQL 16 (Docker), Drizzle ORM, zod, vitest.
Contratto: `../docs/contratto-api.md` · Specifica OpenAPI: `openapi.yaml`.

## Avvio rapido (Windows/PowerShell o bash, dalla cartella `backend/`)

```bash
npm ci                          # dipendenze (lockfile incluso)
cp .env.example .env            # PowerShell: Copy-Item .env.example .env
npm run db:up                   # PostgreSQL 16 in Docker su 127.0.0.1:5433 (crea anche agh_test e il ruolo agh_app)
npm run db:seed                 # AZZERA il DB di sviluppo, applica le migrazioni e carica il seed
npm run dev                     # server su http://127.0.0.1:3000 (npm run start:dev = senza watch)
npm test                        # test (azzera e ripopola il database agh_test)
```

**Ambiente (fail-closed).** Il server vale "sviluppo" solo con `NODE_ENV=development` o `test` dichiarato; qualunque
altro valore, anche assente, è produzione (demo spenta, cookie `__Host-` + `Secure`, chiave `AUTH_MFA_ENCRYPTION_KEY`
obbligatoria: senza, il server non parte e lo dice). `npm run dev`, `npm run start:dev`, `npm run db:seed` e
`npm run db:reset` dichiarano da sé `NODE_ENV=development` se manca; `npm start` no (è l'avvio di produzione). Seed e
reset si rifiutano di girare fuori da sviluppo/test.

**Database già esistente.** Dopo un aggiornamento: `npm run db:migrate`. La `0016_security_hardening` crea la tabella
`security_events`; la `0017_reauth_device_epoch` aggiunge le colonne per la riautenticazione, la revoca dei dispositivi
riconosciuti e la data di registrazione del registro: **senza la 0017 l'accesso non funziona** (il server legge quelle
colonne). La `0018_mvp2_oversight` crea le tabelle del presidio «Sorveglianza umana» (dati dimostrativi a parte:
`npm run db:seed:oversight`); la `0021_mvp2_assurance` quelle delle «Verifiche indipendenti» (`npm run db:seed:assurance`); la
`0022_assurance_t183_t188` le correzioni audit-0.3.0 / sorv-0.2.3 la `0023_t189_t191` quelle di audit-0.4.0 / sorv-0.3.0 la `0024_t192_t195` quelle di audit-0.5.0 / sorv-0.3.1 (tutte **necessarie**: il server legge le colonne nuove).
La `0050_demo_names_and_references` rinomina nei soli dati dimostrativi riconoscibili (righe del seed) i fornitori e
i modelli con nomi di fantasia e riscrive i rinvii del catalogo; non tocca il registro (`audit_events`,
`security_events`), i documenti dei fornitori (sola aggiunta) né i testi scritti dalle persone. Collegamenti
dimostrativi (COL-01, COL-02): `npm run db:seed:connections` (indirizzi finti, nessun invio).
La `0051_giro21_hardening` (**necessaria**: il server legge `auth_sessions.mfa_at` e `initiative_benefits.edited_by`)
non converte dati: le sessioni già aperte restano senza la prova del secondo fattore, quindi chi deve confermare una
nomina conferma prima la propria identità con password e codice. Riscrive il trigger dei riferimenti del confronto,
quello dei benefici e le funzioni `agh_record_origin`, `agh_record_appointment`, `agh_comparison_snapshot_write`
(parametri incoerenti rifiutati).
La `0052_giro22_hardening` (**necessaria**: senza, il database accetterebbe un riferimento del confronto «subito»
dopo un ritiro che il server propone in attesa solo per le origini) non converte dati: riscrive il trigger dei
riferimenti del confronto (primo riferimento dopo un ritiro) e `agh_record_appointment` (attesa delle nomine senza
seconda persona di almeno 24 ore). `ROLE_WAITING_HOURS` (predefinito 72) non scende mai sotto 24, anche se configurato
più basso. Le origini già registrate da un azzeramento del secondo fattore restano nel database ma non contano (regola
applicata al caricamento, nessuna migrazione).
La `0053_giro23_hardening` (**necessaria**: il server scrive `tasks.decision_parties` quando manca una persona ammessa
a decidere) non converte dati: aggiunge `tasks.decision_parties` (parti in causa di una decisione rimasta senza persona
ammessa, per rifare la scelta con la stessa regola) e `role_appointments.recorded_at` (istante reale del database in
cui una nomina è registrata; le righe precedenti restano vuote). Il tetto agli inviti per amministratore si regola con
`INVITE_LIMIT_PER_ADMIN_HOUR` (predefinito 10 l'ora; `0` blocca gli inviti; valori non validi → 10), quello per
organizzazione con `INVITE_LIMIT_PER_TENANT_DAY` (predefinito 50 al giorno).

Altri comandi:

| Comando | Effetto |
|---|---|
| `npm run db:migrate` | applica le migrazioni in `drizzle/` senza toccare i dati |
| `npm run db:generate` | genera una nuova migrazione dallo schema `src/db/schema.ts` |
| `npm run db:seed -- --test` | reset + seed del database di test |
| `npm run db:down` | ferma il container (i dati restano nel volume `agh-pgdata`; `docker compose down -v` li cancella) |
| `npm run typecheck` | controllo dei tipi |

Prova veloce:

```bash
curl -H "X-Demo-User: 20000000-0000-4000-8000-000000000001" http://127.0.0.1:3000/api/v1/dashboard
```

Il seed legge il catalogo da `../docs/analisi/tassonomia.json` (variabile `CATALOG_PATH` per un altro percorso) e lo valida
prima di caricarlo: riferimenti rotti o valori fuori vocabolario fermano il seed.

Se il volume Docker esisteva già prima di `docker/initdb/01-roles.sql`, il ruolo `agh_app` e il DB `agh_test` non vengono creati:
eseguire `docker compose down -v` e poi `npm run db:up`.

## Accesso vero (auth-0.1.4)

Login con e-mail e password (Argon2id), secondo fattore TOTP, sessioni lato server in cookie `httpOnly`, anti-CSRF,
inviti e reimpostazione, amministrazione degli accessi: `docs/contratto-api-auth.md` (sezioni «auth-0.1.4», «auth-0.1.3», «auth-0.1.2»
e «auth-0.1.1»). Le azioni forti dell'amministratore richiedono un'autenticazione recente (5 minuti) e nessuna vale
sul proprio account. «Esci da tutti i dispositivi» non rinnova né la finestra di 5 minuti né la scadenza assoluta.

### Amministratore chiuso fuori (recupero)

Se l'unico amministratore di un tenant non riesce più ad accedere (password dimenticata, sessione rubata usata per
cambiare le cose, telefono del secondo fattore perso), dalle API nessuno può sbloccarlo: lo fa chi gestisce il server,
con l'accesso al database come **proprietario dello schema** (`DATABASE_ADMIN_URL`; con le credenziali applicative
`agh_app` il comando si rifiuta):

```bash
npm run auth:create-admin -- --tenant "<uuid o nome esatto>" --email amministratore@ente.example [--reset-mfa]
```

Il comando riattiva l'account, chiude le sue sessioni, revoca i dispositivi riconosciuti (e con `--reset-mfa` toglie il
secondo fattore) e stampa una sola volta sul terminale un collegamento di reimpostazione. L'operazione resta nel
registro (`auth.admin_bootstrapped`, con `resetMfa`, utente del database, utente del sistema operativo e nome della
macchina); annulla anche le sfide del secondo fattore aperte. Per non arrivarci: almeno due amministratori per tenant (stesso comando).

### Installazione dietro un proxy inverso (nginx, IIS, bilanciatore)

I limiti dei tentativi e gli eventi di sicurezza usano l'IP del client. Dietro un proxy, senza configurazione, tutti i
client hanno l'IP del proxy: un attaccante rallenterebbe tutti. Configurare **`TRUST_PROXY` con l'elenco esplicito
degli indirizzi dei proxy** (es. `TRUST_PROXY=127.0.0.1` con nginx sulla stessa macchina, `TRUST_PROXY=10.0.0.5,10.0.0.6`
o un CIDR): solo da quegli indirizzi si legge `X-Forwarded-For`. `true`, `*` e reti più ampie di /8 (IPv4) o /32 (IPv6),
come `0.0.0.0/0`, sono rifiutati (chiunque potrebbe scegliersi l'IP); così pure `::ffff:0:0/96` (tutti gli IPv4 mappati)
e gli elenchi che insieme coprono più di due /8 IPv4 o due /32 IPv6. Il proxy deve **sostituire** `X-Forwarded-For` con l'IP del client (nginx:
`proxy_set_header X-Forwarded-For $remote_addr;` sul primo proxy esposto, `$proxy_add_x_forwarded_for` solo dietro
altri proxy fidati), servire HTTPS e impostare `Strict-Transport-Security` sulle pagine del frontend. Il backend non va
esposto direttamente se non attraverso il proxy.
Variabili `AUTH_*` documentate in `.env.example` (tutte facoltative in sviluppo). In produzione servono almeno
`AUTH_MFA_ENCRYPTION_KEY` (32 byte in base64) e `AUTH_PUBLIC_BASE_URL`; senza chiave il server non parte. In sviluppo,
senza chiave, ne viene generata una in `backend/.auth-dev-key` (ignorata da git; mai in `.env`).

**Limiti di produzione (T-173, T-179).** Con `NODE_ENV` di produzione il server non parte se un parametro è fuori dai
limiti: ogni variabile letta dal codice è passata in rassegna in `src/config.ts` (`CONFIG_REVIEW`: limite o motivazione
per ciascuna; `PROD_LIMITS`, `protectionProblems`, `productionProblems`), e `test/t179-config.test.ts` fallisce se nel
codice compare una variabile non valutata. Tra gli altri: secondo fattore obbligatorio almeno per admin, caio e
compliance; collegamenti di reimpostazione ≤ 24 h, inviti ≤ 7 giorni, sfide ≤ 15 min; `AUTH_PUBLIC_BASE_URL`, origini
CORS e fidate in https (http solo per localhost, mai «*»); `RATE_LIMIT_MAX` 60–10000; upload ≤ 100 MiB; conservazione
degli eventi di sicurezza 30–400 giorni; niente `REFERENCE_DATE`; `LOG_LEVEL` al più `info`. Il `.env` di sviluppo
(`RATE_LIMIT_MAX=20000`, `REFERENCE_DATE`) non vale in produzione.

### Primo avvio in un'organizzazione vera (giro 24, T-230)

Chi crea, invita o nomina una persona ne diventa «origine»: per 12 mesi quelle due persone non possono decidere l'una
sulle richieste dell'altra. Se il primo amministratore crea tutti (vertice compreso) **e** ha anche un ruolo di governo,
per un anno ogni decisione in cui lui è parte non trova nessuno ammesso. Per questo il primo amministratore deve essere
un **amministratore degli accessi dedicato**, senza ruolo di governo.

1. Chi gestisce il server, con le credenziali del **proprietario dello schema** (`DATABASE_ADMIN_URL`), crea
   l'amministratore degli accessi. Senza `--role` il ruolo è `access_admin`:

   ```bash
   npm run auth:create-admin -- --tenant "<uuid o nome esatto>" --email accessi@ente.example --name "Nome Cognome"
   ```

   Il collegamento d'invito compare **una sola volta** sul terminale: va consegnato alla persona.
2. La persona apre il collegamento, sceglie la password, attiva il secondo fattore e conferma il proprio indirizzo
   e-mail («Sì, è il mio»).
3. Da «Persone e accessi» crea le persone dell'organizzazione con il loro ruolo (vertice, CAIO, Compliance, auditor…).
   Per i ruoli di governo serve la conferma di una seconda persona (il vertice o un altro amministratore). Consigliato:
   un secondo amministratore degli accessi (stesso comando, oppure dalla schermata con la conferma di una seconda
   persona), così nessuno resta chiuso fuori.
4. Ogni persona, al primo accesso, conferma il proprio indirizzo e-mail. Finché non lo fa, un collegamento spedito per
   e-mail a quell'indirizzo conta come se tornasse a chi l'ha scelto (origine, T-231).

**Il primo vertice (giro 25, T-232).** L'amministratore degli accessi da solo non può dare credenziali a chi governa: se
crea il primo membro del vertice, la nomina vale con il periodo di attesa ma il collegamento resta in attesa di una
seconda persona e non torna mai a lui. Percorso dichiarato, con l'invio delle e-mail spento:

1. chi gestisce il server crea il primo membro del vertice con lo stesso comando (`--role board`; diventa anche
   amministratore degli accessi, con l'avviso `originWarning`): collegamento **monouso** sul terminale, consegnato **di
   persona**; nessuna origine verso l'amministratore degli accessi;
2. il membro del vertice imposta la password e conferma le proposte in attesa dell'amministratore degli accessi: i
   collegamenti delle persone nominate li riceve lui (li consegna di persona) e il registro lo scrive
   (`account_origins`, avviso `credentialsHeldBy` in «Persone e accessi»);
3. quando una persona con credenziali passate da altri riceve un ruolo di governo o l'amministrazione, le sue credenziali
   si azzerano e il collegamento nuovo va a chi conferma (o per e-mail all'indirizzo confermato), mai a chi propone.

Migrazione `0056_giro26_email_not_proof.sql` (giro 26, T-233; **conversione di dati**): un collegamento per e-mail a un
indirizzo scelto da un'altra persona non conferma più l'indirizzo; i valori `'email'` di `auth_tokens.delivery` e
`auth_accounts.credentials_source` diventano `'email_unconfirmed'` e le conferme dell'indirizzo già registrate tornano
nulle (tranne per chi ha impostato la password con un collegamento di consegna). Le persone lo confermano di nuovo dopo
un collegamento consegnato di persona. Tabella dei casi: `docs/sicurezza/09-chi-da-potere-a-chi.md`.

**Giro 38** (ricontrollo dei giri 36 e 37, `docs/sicurezza/06-verifica-owasp.md` §0: R37-1, R37-2, R37-3, seme).
Causa comune: la vista «Sicurezza» e il giro d'invio si fidavano di dati che `agh_app` può scrivere (voci del registro,
`params` della coda, `app.user_id` dichiarato). Scelta: dove si può, il fatto lo scrive e lo racconta il database; dove
non si può, la vista lo dice. Migrazione `0069_giro38_mail_single_point.sql` (nessuna conversione di dati; la posta
salvata resta valida, i collegamenti già in coda restano validi). Prove: `test/giro38-agh-app-punto-unico.test.ts`.

- **R37-1, tipo della copertura.** `PAIR_COHERENT` ora controlla anche la direzione (`sameFact`, tabella `COVER_DIRECTION`
  in `src/audit/security-view.ts`): `role.appointed` copre solo un ruolo di governo dato (o l'amministrazione data, o
  l'attivazione di chi nasce con un ruolo di governo), `role.revoked` solo il contrario, `user.role_changed` qualunque
  ruolo; ciò che non è in tabella non copre. Una voce che accompagna un cambio del database ma non lo racconta è «da
  guardare» e dice «Voce del registro per X che non corrisponde al cambio registrato dal database nella stessa
  operazione». La frase delle voci che coprono viene dai valori del database (`factClauses`), non dal nome dell'evento:
  «Nomina registrata per X: ruolo da Acquisti a CAIO.», «Accesso di X disattivato.».
- **R35-1, caso residuo (autore).** Per le righe scritte dopo la migrazione 0069 (`agh_release_marks`), autore dichiarato
  al database e autore della copertura devono coincidere, anche quando sono entrambi assenti: senza autore dichiarato una
  voce a nome di qualcuno non copre più. Le righe di prima restano con la regola del giro 37. `changeRole`, `applyChange`
  e la creazione diretta di una persona con ruolo di governo dichiarano al database chi agisce (`app.user_id`).
- **R37-2, posta in uscita.** (a) Ogni cambio scarta TUTTI i collegamenti d'accesso non spediti dell'organizzazione,
  qualunque sia il `via`, e revoca i loro gettoni non usati. (b) Trigger `email_outbox_access_guard`: sulle righe
  `access_link`/`activation_code` `agh_app` non riscrive destinatario, parametri (`via`, impronta), tipo, collegamento;
  il segreto si può solo cancellare; una riga scartata, spedita o fallita non torna in coda. (c) Punto unico:
  `agh_app` perde INSERT/UPDATE su `tenant_mail_settings` (resta UPDATE dei soli campi della prova d'invio) e la posta
  si cambia solo con `agh_mail_settings_write()` (SECURITY DEFINER, del proprietario). La funzione accetta solo un
  amministratore degli accessi attivo dell'organizzazione e «keep» della password solo per lo stesso server, porta e
  utente. Il trigger riconosce il punto unico da un segnale che `agh_app` non può falsificare (esecuzione dentro la
  funzione del proprietario); fuori dal punto unico (cioè con le credenziali del proprietario) il cambio è sempre «da
  guardare». (d) Il database stesso scrive gli avvisi (`mail.settings_changed`) a tutti gli amministratori attivi, CAIO e
  compliance, compreso chi ha fatto il cambio; fuori dal punto unico l'avviso è urgente («Posta in uscita cambiata
  direttamente nel database»). Il server li spedisce subito dopo (`deliverNotificationRows`). Limite aperto (R38-1,
  gravità Bassa): chi ha le credenziali `agh_app` può scrivere sulla tabella degli avvisi e quindi far sparire o
  riscrivere questo avviso; resta la riga nel registro. Vedi `docs/sicurezza/09-chi-da-potere-a-chi.md`.
- **R37-3, `actorVerified`.** Ora è sempre `false`: il database sa solo la persona DICHIARATA dall'applicazione
  (`declaredActorId`, `actorIsAdmin`), non può verificarla. La voce del database porta come autore «Database (utente
  del database)» e la frase dice «persona dichiarata dall'applicazione, non verificabile dal database».
- **Seme.** `npm run seed` e il seme degli account scrivono nella stessa transazione, come proprietario, la voce
  `seed.demo_loaded` («Dati dimostrativi caricati con il comando del terminale del server…»); i cambi del database scritti dal proprietario nella stessa
  transazione non compaiono più come «cambiati direttamente nel database». La stessa voce scritta con le credenziali
  dell'applicazione non copre nulla ed è da guardare. I database dimostrativi già caricati restano come sono (le 5+5 voci
  restano «da guardare»): basta rifare il seme.
- **Diritti di `agh_app`**: tolti INSERT e UPDATE su `tenant_mail_settings` (restano SELECT e UPDATE di `last_test_at`,
  `last_test_ok`, `last_test_error`); dati EXECUTE su `agh_mail_settings_write` e SELECT su `agh_release_marks`.
- **Che cosa NON si garantisce contro chi ha le credenziali di `agh_app`**: vedi «Che cosa garantisce la vista
  Sicurezza, e contro chi» in `docs/sicurezza/09-chi-da-potere-a-chi.md`.

**Giro 37** (ricontrollo del giro 35, `docs/sicurezza/06-verifica-owasp.md` §0: R35-1, R35-2, R35-3). Migrazione
`0068_giro37_mail_settings_version.sql` (conversione minima: ogni riga di `tenant_mail_settings` riceve un numero di
versione; il registro non si tocca). Prove: `test/giro37-residui-giro35.test.ts`.

- **R35-1, copertura che dice il contrario.** In «Sicurezza degli accessi» un evento della piattaforma nasconde un
  `db.*` solo se racconta lo STESSO cambio (`PAIR_COHERENT` in `src/audit/security-view.ts`): stessa persona, stessa
  direzione (disattivazione ↔ `active`/`disabled` spenti, riattivazione ↔ accesi), stesso ruolo prima e dopo, stesso
  valore dell'amministrazione, stessa posta; se il `db.*` ha un autore dichiarato, la copertura deve avere lo stesso.
  L'abbinamento è **uno a uno** (`matchOneToOne`): una copertura nasconde al più un cambio per valore (una disattivazione
  della piattaforma tocca account e persona: copre quei due, non due disattivazioni). Vale anche per il comando da riga
  di comando del giro 36 (`auth.admin_bootstrapped` copre solo la persona creata, l'amministrazione data se la voce dice
  `accessAdmin` e l'account riattivato, uno per valore). Resta il limite noto: chi ha `agh_app` può scrivere una
  copertura coerente, che resta visibile.
- **R35-2, posta cambiata senza impronta.** Trigger `tenant_mail_settings_guard` (BEFORE INSERT OR UPDATE): a ogni cambio
  di stato, server, porta, sicurezza, utente, segreto, chiave, mittente, risposte o persona (a) scrive `db_version` da una
  sequenza sua (agh_app non la usa e non sceglie il valore), `updated_at = clock_timestamp()` e `updated_by` = persona
  di `app.user_id` solo se è un amministratore degli accessi attivo, altrimenti nullo; (b) scarta i collegamenti
  d'accesso in coda per la posta dell'organizzazione; (c) scrive `db.mail_settings_changed` nel registro (`viaMailPoint`
  se l'applicazione dichiara `app.mail_change`). L'impronta del giro d'invio (`mailStamp`) è ora `db_version`. Senza
  `updated_by` la posta dell'organizzazione non porta collegamenti d'accesso (`accessLinksSource: none`, il collegamento
  torna a chi lo genera come senza posta). Nella vista: «Posta in uscita cambiata direttamente nel database», da guardare,
  se non c'è nella stessa transazione il `mail.settings_set` / `mail.settings_removed` coerente; le due voci della
  piattaforma ora compaiono anche lì (gruppo credenziali). I collegamenti in coda con l'impronta di prima vanno rigenerati.
- **R35-3, dettaglio di rete degli invii.** Coda (`last_error`), `job_item_failures`, `GET /jobs/failures`, vista
  «Sicurezza», registro (`email.failed`, `job.item_failed`) e avvisi usano gli stessi 5 esiti della prova (`ECONNECTION`,
  `EAUTH`, `ETLS`, `EENVELOPE`, `ESEND` = «invio non riuscito»). Il dettaglio va solo nel log del server («invio di una
  e-mail non riuscito», `mailError`). Le righe di `job_item_failures` scritte prima si mostrano già generiche; le voci del
  registro già scritte restano come sono. «Indirizzo interno non ammesso» non chiude più la riga al primo tentativo (il
  numero di tentativi lo avrebbe rivelato): si ritenta come un nome inesistente, senza connessioni verso la rete interna.

**Giro 36** (primo avvio senza falso allarme). Migrazione `0067_giro36_audit_session_user.sql` (nessuna conversione
di dati): il trigger `audit_events_tx_stamp` scrive anche `db_session_user` (session_user) su ogni riga nuova del
registro. `npm run setup` registra «Primo amministratore degli accessi creato durante l’installazione, da riga di
comando», `npm run auth:create-admin` «Amministratore degli accessi ripristinato da riga di comando, con il comando di
recupero» (`after.firstSetup`). In «Sicurezza degli accessi» il cambio `db.*` scritto dal proprietario nella stessa
transazione di `auth.admin_bootstrapped` non si ripete; il primo avvio è una voce normale, il recupero resta da guardare.
Scritte da agh_app, quelle voci non coprono niente. Le installazioni fatte dopo la 0062 si correggono da sole, senza
toccare il registro. Dettagli: `docs/sicurezza/09-chi-da-potere-a-chi.md`, giro 36; prove `test/giro36-primo-avvio.test.ts`.

**Giro 35** (residui del ricontrollo dei giri 32–34, `docs/sicurezza/06-verifica-owasp.md` §0). Migrazioni
`0065_giro35_search_path_temp.sql` (nessuna conversione di dati), `0066_giro35_demo_person_texts.sql` (converte solo i
testi dimostrativi, vedi sotto) e, per MVP 3, `src/mvp3/migrations/0028_mvp3_search_path.sql`. Contratto 0.36.0.

- **R32-1, tabelle temporanee come «ombra».** Tutte le funzioni `SECURITY DEFINER` e tutte le funzioni PL/pgSQL dello
  schema hanno `search_path = public, pg_temp` (`pg_temp` per ultimo: le tabelle temporanee della sessione non passano
  più davanti a quelle vere). In più il diritto `TEMPORARY` sul database è tolto a `PUBLIC` e ad `agh_app`: il server non
  usa tabelle temporanee (le usano solo due test, con il proprietario, che lo conserva). Le due difese insieme: la prima
  vale anche se un domani qualcuno ridà il diritto; la seconda copre le funzioni SQL semplici e ogni nome senza schema.
  Le letture della vista «Sicurezza» nel codice non sono ingannabili: un oggetto temporaneo esiste solo nella sessione
  di chi lo crea, mai nelle connessioni del server; e `agh_app` non ha `CREATE` né sul database né sullo schema.
  - **Installazioni esistenti:** `npm run db:migrate` (Docker: `docker compose run --rm admin npm run db:migrate`) con
    il proprietario del database. Se le migrazioni girano con un utente che non possiede il database, PostgreSQL dà solo
    un avviso e il diritto resta: allora chi gestisce il server esegue a mano
    `REVOKE TEMPORARY ON DATABASE <nome> FROM PUBLIC, agh_app;` (il punto `search_path` vale comunque).
  - **Installazioni nuove con Docker:** lo toglie già lo script iniziale (`docker/db-init/01-ruolo-applicazione.sh`).
  - **Funzioni future:** `test/giro35-residui-sicurezza.test.ts` fallisce se nasce una funzione `SECURITY DEFINER` (o
    PL/pgSQL) senza `search_path = public, pg_temp`: va scritto nella migrazione che la crea.
- **R32-2, copertura retrodatata.** L'evento della piattaforma abbinato a un `db.*` vale solo se il suo `occurred_at`
  cade entro 2 minuti dall'inizio della transazione stampato dal trigger (`db_tx_started_at`). Una copertura retrodatata
  o nel futuro non nasconde più il `db.*`, che resta «da guardare». Resta il limite del giro 32: una copertura con
  l'istante vero nasconde il `db.*`, ma resta visibile lei.
- **R34-1 / R34-2 / R34-3, collegamenti dalla posta dell'organizzazione.** Salvare o togliere la posta
  dell'organizzazione scarta i collegamenti d'accesso ancora in coda per quella posta (vanno rigenerati; registro:
  `accessLinksDropped`). Ogni collegamento in coda porta l'impronta della configurazione e chi l'ha scelta
  (`params.mailStamp`, `params.mailBy`): il giro d'invio spedisce solo se sono ancora quelle (righe senza impronta,
  cioè accodate prima del giro 35: scartate), rilegge tutto con la riga bloccata subito prima di spedire, e registra
  l'origine `tenant_mail` per chi ha scelto il server usato davvero. Un collegamento parte solo dal canale scritto
  all'accodamento (`params.via`). Se la modalità rigorosa si accende mentre un collegamento sta partendo, la riga resta
  `skipped` (mai riscritta `sent`) e il collegamento viene annullato.
- **R34-4.** La `0066` converte «Fabio Scialanga» → «Franco Serra» nei testi generati delle due organizzazioni
  dimostrative anche dove la 0064 li aveva saltati (dipendeva dall'ordine del ciclo). Stesse regole della 0064: solo id
  fissi del seed, solo la stringa esatta, mai il registro. Il seed era già giusto.
- **R34-5.** La prova della posta risponde con 5 esiti generici (`ECONNECTION`, `EAUTH`, `ETLS`, `EENVELOPE`, `ESEND`):
  nome inesistente e indirizzo interno sono «server non raggiungibile». Il dettaglio va solo nel log del server. Resta
  la differenza di tempo fra un rifiuto immediato e un tempo scaduto (prove limitate a 3 ogni 10 minuti).

Migrazione `0062_giro32_db_event_same_tx.sql` (giro 32, R31-1; **nessuna conversione di dati**).

- Ogni riga nuova di `audit_events` riceve dal database la sua transazione (`db_txid` = `txid_current()`,
  `db_tx_started_at` = `now()`), scritte da un trigger qualunque valore arrivi; non entrano nella riga canonica della
  catena (impronte invariate, `npm run audit:verify` come prima).
- «Sicurezza degli accessi» nasconde un `db.access_state_changed` / `db.role_or_admin_changed` dichiarato dal punto
  unico solo se nella stessa transazione, sulla stessa persona, c'è l'evento della piattaforma corrispondente
  (`DB_EVENT_PAIRS` in `src/audit/security-view.ts`); altrimenti lo mostra «da guardare». La sola variabile
  `app.access_change` / `app.role_change` non basta più.
- **Eventi già scritti** (senza transazione registrata): regola di prima, nascosti se dichiarati dal punto unico. Un
  cambio «travestito» fatto prima dell'aggiornamento resta nel registro ma non compare nella vista.
- L'inserimento di un account già disattivato con le credenziali applicative scrive anch'esso `db.access_state_changed`
  (il proprietario dello schema, cioè seed e comando del primo amministratore, resta escluso). Un `users` inserito non
  attivo non è un cambio e non si registra.
- **Limite che resta:** chi ha `agh_app` può scrivere a mano, nella stessa transazione, anche l'evento della piattaforma;
  così il `db.*` si nasconde, ma resta visibile la voce scritta a mano («Accesso di … disattivato»).
- Nessun cambio nelle API. Test: `test/giro32-db-event-same-tx.test.ts`.

Migrazione `0061_giro31_access_mode_residuals.sql` (giro 31, R30-1 … R30-4; **conversione minima**: le proposte di
spegnimento esistenti ricevono `created_at = proposed_at`, l'unico valore disponibile; nessun'altra riga cambia).

- `access_mode_proposals.created_at`: la scrive il database (`clock_timestamp()` nel trigger d'inserimento), non si
  cambia; la liberazione vuole `created_at + 24 ore` e `release_at` passati, entrambi con l'orologio del database.
- Tutte le funzioni sulla proposta di spegnimento prendono prima il lucchetto dell'organizzazione (lo stesso del server).
- `agh_access_mode_lapse_gone()`: fa decadere le proposte di chi non è più un amministratore attivo.
- `agh_set_strict_access(true, …)` revoca anche i collegamenti sull'account di chi accende (`ownLinksRevoked`).
- Trigger `agh_access_state_logged`: ogni cambio di `users.active` o `auth_accounts.disabled_at` scrive
  `db.access_state_changed`.
- **Ordine**: dopo `0058`, `0059` e `0060`. Nell'installazione Docker su un database già in uso: copia di sicurezza,
  poi `docker compose run --rm admin npm run db:migrate`.

Migrazione `0060_giro30_access_mode_db.sql` (giro 30, R28-1/R28-2/R28-5; **nessuna conversione di dati**: le proposte
di spegnimento già decise restano come sono, una `pending` resta valida e si decide con le funzioni nuove).

- La proposta di spegnimento nasce solo `pending`, senza esito, fatta da un amministratore attivo (trigger BEFORE
  INSERT); l'esito lo scrive solo `agh_access_mode_close` (conferma o respinta di un'altra persona attiva con titolo,
  annullo o liberazione di chi propone, attesa controllata con l'orologio del database), che spegne l'opzione e scrive
  l'evento nella stessa transazione; le scadenze `agh_access_mode_expire`. `agh_app` perde l'UPDATE diretto su
  `access_mode_proposals`; `agh_set_strict_access(false, …)` rifiuta sempre.
- `agh_set_strict_access(true, …)` revoca i collegamenti aperti di chi governa o amministra coniati a opzione spenta e
  scrive `access.strict_enabled` (con `linksRevoked`).
- Tipo di origine nuovo `console_same_hand` (membro del vertice creato dalla console insieme al primo amministratore).
- **Ordine**: dopo `0058` e `0059`. Sul server che non ha ancora il giro 29: `npm run db:migrate` applica `0059` (con la
  sua conversione) e poi `0060`. Nell'installazione Docker su un database già in uso: copia di sicurezza, poi
  `docker compose run --rm admin npm run db:migrate` (le migrazioni non partono più da sole negli aggiornamenti).

Migrazione `0059_giro29_strict_access_option.sql` (giro 29; **conversione di dati**). Il «governo rigoroso degli
accessi» (meccanismo dei giri 19–28) diventa un'opzione per organizzazione, `tenants.strict_access_governance`,
SPENTA per le organizzazioni nuove ed esistenti.

- **Spenta**: l'amministratore crea persone, assegna ruoli, dà e toglie l'amministrazione, manda collegamenti, azzera
  il secondo fattore, disattiva e riattiva con effetto immediato (nomine con `via = 'direct'`, che il database accetta
  solo con l'opzione spenta). Le origini restano scritte ma non limitano chi decide.
- **Accesa**: tutto come al giro 28. Si accende da `PUT /access-governance` (un amministratore, subito); si spegne con
  una proposta che conferma una seconda persona (tabella `access_mode_proposals`; la funzione `agh_set_strict_access`
  rifiuta lo spegnimento senza una proposta confermata).
- **Conversione**: per ogni organizzazione le proposte sugli accessi in attesa diventano `cancelled` (motivo scritto,
  evento `role.proposal_lapsed` con attore «Sistema») e le attività «Consegnare le credenziali» aperte si annullano
  (esito `strict_off`). Le persone create in attesa di conferma restano inattive: l'amministratore le riattiva con un clic.
- Il seed dimostrativo accende l'opzione nelle due organizzazioni (per i test dei giri 19–28); con
  `SEED_STRICT_ACCESS=off` le lascia spente.
- Nuove `GET /onboarding` e `PATCH /organization` (perimetro: CAIO o vertice, funzione `agh_set_expected_ai_systems`).
- Primo avvio (`npm run setup`): organizzazione, amministratore ed eventuale membro del vertice in una sola transazione.
- Ordine sul server che non ha ancora il giro 28: `npm run db:migrate` applica `0058` e poi `0059` insieme.

Migrazione `0058_giro28_enable_two_person.sql` (giro 28, T-237; nessuna conversione di dati: si allarga solo il vincolo
sui tipi di proposta con `enable`).

- **Riattivazione di chi governa o amministra** in due persone (proposta `enable`, risposta 202).
- **Consegna a conoscenza divisa anche alla creazione** con ruolo di governo e al nuovo collegamento di chi governa (T-236).
  Con l'invio delle e-mail acceso e l'indirizzo confermato dalla persona il collegamento intero parte solo per e-mail
  a lei (come prima); con l'indirizzo non confermato non parte più per e-mail.
- **Tetto alle richieste di disattivazione** (T-238): 5 richieste non confermate per persona e 10 per chi chiede in 24 ore, poi 429.
- **Seggi mai attivati** (persona creata che non ha mai impostato la password): non decidono e si disattivano subito.
- **Proposte di chi viene disattivato**: decadono.
- **«Consegnare le credenziali»** non si completa a mano (T-239).
- **Prestazioni**: `GET /dashboard` memorizza le letture ripetute dentro la richiesta (`src/db/read-cache.ts`).
- I collegamenti d'invito per create/invite emessi prima della 0058 non chiedono il codice e scadono da soli.

Migrazione `0057_giro27_split_handover.sql` (giro 27, T-235; nessuna conversione di dati).

- **Consegna a conoscenza divisa.** Dopo un azzeramento, il collegamento nuovo va a chi conferma e il codice di
  attivazione a chi ha proposto. Chi ha proposto lo legge una volta con `POST /role-proposals/:id/activation-code`;
  in alternativa il codice parte per e-mail all'indirizzo confermato dalla persona. `POST /auth/password/reset`
  vuole entrambi. Del codice si conserva solo l'impronta, e al quinto codice sbagliato il collegamento si annulla.
- **Disattivazione di chi governa o amministra.** È una proposta in due persone (tipo `disable`): le sessioni si
  chiudono subito, la disattivazione vale alla conferma.
- I collegamenti di consegna aperti prima della 0057 non chiedono il codice e scadono da soli.

Migrazione `0055_giro25_credential_handover.sql`: colonne `auth_accounts.credentials_handover_at`,
`auth_accounts.credentials_source`, `auth_tokens.delivery` (nessuna conversione di dati; gli account esistenti risultano
«credenziali di provenienza non nota» e alla prossima nomina di governo si azzerano se hanno origini da altre persone).

Che cosa può fare l'amministratore degli accessi: gestire persone, nomine, credenziali, vedere gli avvisi, gli eventi di
sicurezza e le attività affidate a lui (per esempio «manca una persona ammessa a decidere»). Nient'altro: ogni pagina
di governo gli risponde `403 ACCESS_ADMIN_ONLY`. Non decide mai nulla di governo, quindi le persone che crea restano
libere di decidere tra loro.

Se si sceglie comunque un ruolo di governo (`--role caio`), il comando lo scrive in chiaro, e la schermata delle persone
mostra lo stesso avviso (`originWarning`): «Le persone che crei o nomini non potranno decidere sulle tue richieste per
12 mesi, e tu sulle loro: usa un amministratore degli accessi dedicato». È il caso dei dati dimostrativi (Franco è CAIO e
amministratore). Se una decisione resta senza nessuno ammesso e non c'è un amministratore, un membro del vertice o un CAIO
libero da legami, l'attività «manca una persona ammessa a decidere» arriva come avviso urgente a tutti i ruoli di
governo, con queste stesse istruzioni.

La migrazione `0054_giro24_access_admin` (**necessaria**) aggiunge il ruolo `access_admin` e le colonne
`auth_accounts.email_chosen_by` e `auth_accounts.email_confirmed_at`; non converte dati.

Il seed di sviluppo dà agli utenti demo la password `Accesso-Demo-2026` (come i mock del frontend; mai in produzione).

### Sicurezza operativa: credenziali del database e registro degli eventi (rischio residuo accettato, audit-0.8.0)

Le regole di segregazione sono nel server (punto unico `src/domain/policy.ts`) e, per le colonne principali, anche nel
database (trigger `can_assign`, approvazioni registrate da funzioni `SECURITY DEFINER`, tabelle in sola aggiunta). Resta
un limite che il database **non** può chiudere da solo: chi possiede le credenziali del ruolo applicativo `agh_app`
può impostare la persona della sessione (`app.user_id`) o il segno dei ricalcoli automatici (`app.auto_assign`), e quindi
dichiararsi un'altra persona o far passare un'assegnazione come automatica. È un rischio accettato e documentato
(`docs/sicurezza/06-verifica-owasp.md`), non un difetto: il rimedio è operativo, in due parti.

1. **Custodia delle credenziali.**
   - Le password di `agh_app` e `agh_owner` stanno in un **gestore dei segreti** (per esempio il vault del fornitore cloud,
     HashiCorp Vault, Azure Key Vault), mai in file di configurazione versionati né nelle mani delle persone.
   - Il processo del backend le riceve all'avvio (variabili d'ambiente iniettate dal gestore o file montato in sola
     lettura); `agh_owner` serve solo alle migrazioni ed è usato da una pipeline separata, non dal server in esercizio.
   - **Rotazione** periodica (almeno ogni 90 giorni) e subito dopo ogni uscita di personale con accesso all'infrastruttura;
     accesso di rete al database **solo dal server** dell'applicazione (rete privata, regole del firewall, niente porta
     pubblica); accessi amministrativi diretti con utenze personali, nominative e registrate.
2. **Registro degli eventi esterno e non modificabile.**
   - Gli eventi di sicurezza e di decisione (`audit_events`, `security_events`) si copiano di continuo in un archivio
     **WORM** (scrittura una volta, lettura molte: per esempio bucket con blocco degli oggetti in modalità «compliance»)
     o in un sistema di raccolta dei log gestito da altri, con conservazione fissata.
   - In aggiunta, la **catena delle impronte** (dalla migrazione 0031, vedi «Catena delle impronte del registro» sotto):
     ogni evento porta l'impronta del precedente; l'impronta di testa (`npm run audit:head`) si firma e si conserva fuori
     dal database. Chi altera o cancella un evento rompe la catena e la verifica (`npm run audit:verify`) lo mostra.
   - Chi amministra il database non deve poter amministrare anche l'archivio esterno (segregazione dei ruoli tecnici).

**Rete del database sul verificatore: che cosa copre e che cosa no (audit-0.9.0).** Il trigger
`actions_verifier_not_party` (migrazioni `0027_t201.sql` e `0028_t202.sql`) rifiuta come verificatore del lavoro di
verifica il responsabile dell'azione o dell'impiego. Con la 0027 il controllo scattava solo quando si scriveva il
verificatore: con le credenziali `agh_app` si poteva **nominare prima** un verificatore ammesso e **poi renderlo
responsabile** dell'azione. La `0028` chiude questo caso: il verificatore ancora da fare si ricontrolla anche quando
cambiano il responsabile dell'azione, l'impiego o il tipo di dovere. **Resta aperto** (rischio residuo, solo con le
credenziali `agh_app`): rendere il verificatore già nominato **responsabile dell'impiego** (`ai_systems.owner_id`) dopo
la nomina. Il database non lo ricontrolla (un trigger sugli impieghi bloccherebbe i passaggi di consegne legittimi); lo
ricontrolla il server al momento della verifica (punto unico, `SoD-VER-1`), e il rimedio operativo è quello dei due punti
sopra.

**Altri rischi residui accettati (audit-0.10.1).** Il server non li può chiudere da solo; vanno tenuti presenti in esercizio.

- **Criteri della prova propria scritti da chi ne risponde.** Quando un fornitore o un impiego si prova «con un test
  nostro», i criteri del test li scrive il responsabile, che è anche chi ha interesse a superarlo. Il server registra chi
  li ha scritti e quando, ma non ne giudica la bontà. Rimedio: i criteri si fanno rivedere da una seconda persona (Compliance
  o la verifica indipendente) prima di usare il risultato come prova.
- **«Inviata» è una dichiarazione.** Per una comunicazione alle autorità (Garante, autorità di vigilanza) o a un fornitore,
  lo stato «inviata» con data, destinatario e canale è un'**attestazione** di chi la registra: il server non può verificare
  che l'invio sia avvenuto davvero. Consiglio: allegare sempre la **ricevuta** (ricevuta PEC, protocollo del portale,
  conferma di consegna) come evidenza dell'invio.
- **Cambio del responsabile di un impiego (`ai_systems.owner_id`) non ricontrollato dal trigger.** Vedi il paragrafo sopra:
  il database non ricontrolla le nomine già fatte quando cambia il responsabile dell'impiego; lo fa il server al momento
  della decisione o della verifica (punto unico: `SoD-RED-1`, `SoD-RED-2`, `SoD-VER-1`) e alla riattivazione di una persona
  (un'attività non torna a chi nel frattempo è diventato parte in causa).

**Migrazioni 0029 e 0030 (audit-0.10.1).** `0029_t206.sql` aggiunge `tasks.decider_roles`: i ruoli di chi decide una
riduzione della tutela, fissati alla nascita dell'attività con l'unica regola (`DECISION_RULES[c].roles`); un trigger
impedisce di cambiarli dopo. `0030_t207.sql` ammette lo stato `lapsed` della rinuncia alla penale (decadenza per mancanza di
chi decide: prima il vincolo la rifiutava e il giro quotidiano di quel tenant si annullava).

**Migrazione 0031 (audit-0.10.2).** `0031_t208_chain.sql`: tabella `job_item_failures` (oggetti che il giro automatico
non è riuscito a elaborare, T-208), catena delle impronte su `audit_events` e `security_events` (colonne `chain_seq`,
`prev_hash`, `hash`, trigger e calcolo delle righe esistenti nello stesso ordine), `event_chain_anchors` (àncore delle
chiusure di segmento), `event_chain_checks` (esiti delle verifiche), `reduction_reopenings` (riaperture motivate del tetto
delle riduzioni). Le tabelle nuove sono in sola aggiunta, tranne `job_item_failures`.

### Catena delle impronte del registro (audit-0.10.2)

**Che cosa fa.** Ogni riga del registro dell'organizzazione (`audit_events`) e degli eventi di sicurezza
(`security_events`) porta l'impronta (sha256) della riga precedente e della propria: `hash = sha256(prev_hash | riga
canonica)`. C'è una catena per organizzazione e, per gli eventi di sicurezza senza organizzazione, una catena a parte
(`-`). Il trigger `BEFORE INSERT` calcola l'impronta e la posizione (`chain_seq`) sotto un lock consultivo **per catena**
(`pg_advisory_xact_lock`, mai un lock di tabella). Modificare o cancellare righe è vietato dal database (anche in modalità
di replica). Degli eventi di sicurezza si possono aggiornare solo il contatore e l'ultimo istante dell'aggregazione (non
fanno parte della riga canonica); la conservazione di 90 giorni diventa una **chiusura di segmento**
(`security_events_close_segment`): prima di togliere le righe più vecchie si scrive un'àncora con l'impronta dell'ultima
riga tolta, e la catena che resta si verifica a partire da lì. Mai meno di 30 giorni.

**Come si usa la verifica.**

```powershell
# tutte le organizzazioni, entrambe le catene; registra l'esito
npm run audit:verify -- --tenant all
# una organizzazione, solo il registro, da riga 100 a riga 250 (verifica parziale: non registra l'esito)
npm run audit:verify -- --tenant <uuid> --table audit_events --from 100 --to 250
# eventi di sicurezza senza organizzazione
npm run audit:verify -- --tenant -
```

L'uscita è `0` se tutto torna, `2` se una catena è rotta (con la **prima riga** in cui non torna e il motivo), `1` per un
errore d'uso. Basta `DATABASE_URL` con le credenziali dell'applicazione. Il giro quotidiano fa la stessa verifica una
volta al giorno per ogni organizzazione: se trova una rottura scrive l'evento `audit.chain_broken` e manda un avviso
urgente al CAIO, all'auditor e a chi amministra la piattaforma. L'ultimo esito e l'impronta di testa si leggono da
`GET /api/v1/audit-chain` (CAIO, auditor, amministratore).

**Impronta di testa da firmare fuori dal sistema.**

```powershell
npm run audit:head -- --tenant <uuid> --out impronta-2026-12-08.json
```

Il file (formato `agh-chain-head/1`, JSON stabile: organizzazione, istante, e per ogni catena posizione e impronta
dell'ultima riga) non si sovrascrive mai. Lo si firma o marca temporalmente con uno strumento esterno (per esempio una
marca temporale qualificata o la firma digitale dell'ufficio) e lo si conserva **fuori** dal database, in un archivio che
chi amministra il database non controlla. Lo stesso documento si scarica da `GET /api/v1/audit-chain/head`. Per
controllare: si rifà la verifica e si confronta l'impronta della riga indicata nel file con quella attuale (se la catena
è integra e l'impronta della riga coincide, nulla prima di quel punto è stato cambiato).

**Limite dichiarato.** La catena scopre chi modifica o cancella righe **senza** ricalcolare tutto. Chi controlla il
database con i privilegi del proprietario può spegnere i trigger e **riscrivere l'intera catena** in modo coerente: lo
scopre solo il confronto con un'impronta di testa conservata fuori dal sistema. Il lock per catena serializza le
transazioni che scrivono eventi della stessa organizzazione fino al loro commit (accettato: le scritture sono brevi).

### Algoritmo delle impronte sostituibile e firma ML-DSA della testa (migrazione 0044)

Inventario della crittografia e predisposizione post-quantistica:
[`docs/sicurezza/08-crittografia-e-post-quantum.md`](../docs/sicurezza/08-crittografia-e-post-quantum.md).

- **Algoritmo per voce.** Ogni riga di `audit_events` e `security_events` registra il proprio algoritmo nella colonna
  `hash_alg`. `AUDIT_CHAIN_HASH` sceglie quello delle righe nuove: `sha256` (predefinito), `sha384`, `sha512`,
  `sha3-256` o `sha3-512`. I due `sha3` richiedono `pgcrypto`, che la 0044 prova a installare.
  - Il server lo passa alla sessione del database come `app.chain_hash`.
  - Le connessioni che non lo impostano (seed, console `psql`) scrivono `sha256`. Per una copertura uniforme si può
    aggiungere `ALTER DATABASE agh SET app.chain_hash = 'sha512'`.
- **Cambiare algoritmo non riscrive niente.** La catena diventa mista: `npm run audit:verify` controlla ogni riga con il
  suo algoritmo e stampa, per catena, quante righe ci sono per ciascun algoritmo. `GET /api/v1/audit-chain` riporta
  `headAlg` e `newEntriesAlg`.
- **La migrazione 0044 non converte dati.** Le righe esistenti ricevono `hash_alg = 'sha256'` come valore predefinito,
  senza ricalcolo, e restano verificabili. La migrazione crea anche un indice su `audit_events`: durante la creazione
  le scritture del registro aspettano. Va applicata in un momento tranquillo.
- **Firma facoltativa dell'impronta di testa (ML-DSA, FIPS 204; richiede Node con OpenSSL 3.5 o successivo).**

  ```powershell
  # una volta sola, su una macchina di fiducia; i file NON possono stare dentro il progetto
  npm run audit:keygen -- --private D:\chiavi\agh-head.key --public D:\chiavi\agh-head.pub   # [--alg ml-dsa-87]
  # firma: AUDIT_HEAD_SIGNING_KEY=D:\chiavi\agh-head.key
  npm run audit:head -- --tenant <uuid> --out testa-2026-12-10.json --sign
  # controllo, anche mesi dopo: firma valida, catena integra fino a quella riga, stessa impronta
  npm run audit:verify -- --signature testa-2026-12-10.json --public-key D:\chiavi\agh-head.pub
  # come prova ATTUALE: una testa più vecchia di N giorni non vale (anche AUDIT_HEAD_MAX_AGE_DAYS)
  npm run audit:verify -- --signature testa-2026-12-10.json --public-key D:\chiavi\agh-head.pub --max-age-days 7
  ```

  Una testa firmata vecchia resta la prova vera di uno stato passato, ma non dice nulla delle righe venute dopo: la
  verifica stampa sempre l'età e quante righe sono venute dopo la riga firmata; con `--max-age-days` una testa più
  vecchia è «NON ATTUALE» e l'esito è negativo.

  Senza `AUDIT_HEAD_SIGNING_KEY` la firma è spenta e `--sign` lo dice. La chiave privata non va mai sul server, nel
  database o nel deposito. La firma protegge il documento della testa, conservato fuori dal sistema; non sostituisce
  la marca temporale né la conservazione esterna.

### T-209 e limiti della sessione del database (audit-0.10.3)

**Migrazione 0032 (`0032_t209.sql`).** Con le credenziali `agh_app` si poteva retrodatare `last_at` degli eventi di
sicurezza e poi chiamare la chiusura di segmento con una soglia di 31 giorni: sparivano gli eventi di oggi, con àncore
che sembravano normali. Ora il database: accetta su `security_events` solo l'aumento del contatore (1–10 per volta) e
l'ultimo istante «adesso» (mai indietro); rifiuta eventi nuovi con istanti non attuali (trigger `security_events_fresh`);
considera vecchia una riga solo se lo sono il primo e l'ultimo istante; non lascia più a `agh_app` la funzione con la
soglia (`security_events_close_segment`), ma solo `security_events_retention_purge()` senza argomenti. L'àncora registra
quante righe, da quale a quale posizione, il più vecchio e il più recente istante e la soglia usata: una chiusura anomala
si vede (`select * from event_chain_anchors order by created_at desc`).

**Soglia di conservazione.** È nel database, non nel processo: la cambia solo il proprietario.

```sql
-- con DATABASE_ADMIN_URL (agh_owner), tra 30 e 400 giorni
update security_retention_settings set retention_days = 120, updated_at = now();
```

`SECURITY_EVENTS_RETENTION_DAYS` resta il valore atteso (controllato in produzione): se lo cambi, riportalo qui.

**Limiti della sessione** (ruolo applicativo, impostati dal server a ogni connessione): `DB_STATEMENT_TIMEOUT_MS`
(30000), `DB_LOCK_TIMEOUT_MS` (10000), `DB_IDLE_IN_TX_TIMEOUT_MS` (60000); in produzione obbligatori entro i limiti di
`PROD_LIMITS`. Una transazione aperta e ferma si chiude da sola e libera il lock della catena del registro del tenant.
Il giro automatico gira con gli stessi limiti per istruzione; la verifica quotidiana della catena alza il proprio limite a
10 minuti per la sola transazione del giro. Script e test che usano `createDb` senza limiti (seed, migrazioni,
`audit:verify`) non li hanno.

**Giro 19: verifica della catena senza lock di scrittura.** La verifica non gira più dentro la transazione del giro:
`dailyChainVerification` parte **dopo** il commit della transazione del tenant, legge fino alla testa fissata all'avvio
(`chain_seq` più alto), a segmenti di `CHAIN_VERIFY_SEGMENT_ROWS` righe (20000), ognuno in una transazione di **sola
lettura** con limiti propri (`CHAIN_VERIFY_LIMITS`: istruzione 120 s, lock 2 s, inattività 60 s); dopo ogni segmento
integro salva il punto di ripresa in `event_chain_progress`. Una verifica interrotta riparte da lì (stessa testa); una
rottura la chiude. Le scritture dell'applicazione non aspettano mai la verifica. Limiti di sessione dichiarati:
`npm run audit:verify` (`src/audit/chain-cli.ts`, `SESSION_LIMITS`: istruzione 120 s, lock 5 s, inattività 120 s; la
verifica completa è a segmenti con `--resume`, le verifiche parziali sono di sola lettura e non registrano l'esito) e
`src/jobs/run-deadlines.ts` (stessi valori, passati a `createDb`).

**Giro 19 (T-214): traccia dei cambi di ruolo nel database.** I trigger `users_role_logged` e
`auth_accounts_admin_logged` (migrazione 0038, `ENABLE ALWAYS`, `SECURITY DEFINER`) scrivono nel registro
(`audit_events`, azione `db.role_or_admin_changed`, dentro la catena delle impronte) ogni cambio di `users.role` e di
`auth_accounts.is_admin`, da qualunque via: applicazione, script, console. `auth_accounts_admin_guard` rifiuta il cambio
del flag di amministratore all'utente applicativo fuori dal punto unico (`app.role_change`). **Limite dichiarato:** chi
possiede le credenziali di `agh_app` può impostare `app.role_change` e cambiare ruolo o flag senza passare dalle due
persone: il cambio **resta nel registro** (il trigger non si spegne senza il proprietario) ma non è impedito; chi ha le
credenziali del proprietario può spegnere anche il trigger (vale il limite della catena descritto sopra). Si controlla
con `select * from audit_events where action = 'db.role_or_admin_changed' order by chain_seq desc` confrontando con le
voci `role.appointed` / `role.revoked`: un cambio del database senza la nomina corrispondente è fuori dal punto unico.

**Giro 20 (migrazione 0039): origini, tabelle che `agh_app` non scrive a mano, residui di T-214.**
- `account_origins` (chi ha creato, invitato, reimpostato le credenziali, azzerato il secondo fattore, nominato, dato il
  flag di amministratore, ricevuto il collegamento) e `role_appointments`: `agh_app` le **legge** soltanto; le scrive solo
  con le funzioni `agh_record_origin` e `agh_record_appointment` (`SECURITY DEFINER`), che controllano organizzazione e
  persone e, per una nomina «in due persone», una proposta confermata dalle stesse persone. Sola aggiunta (nessun
  `UPDATE`/`DELETE`). **Limite dichiarato:** con le credenziali di `agh_app` si possono **aggiungere** righe con queste
  funzioni; un'origine in più aggiunge solo esclusioni (non toglie mai una regola), una nomina in più può cambiare
  l'annotazione «ha il ruolo dal …» o far scattare un avviso di ritorno al ruolo precedente. Non si può togliere né
  correggere una riga esistente.
- `event_chain_progress`: `agh_app` non la scrive più; il punto di ripresa avanza solo con
  `agh_chain_progress_advance`, che **riverifica nel database** il tratto dichiarato (impronte, anelli, legame con la
  riga precedente o con l'àncora). Una verifica ripresa a metà è registrata con `event_chain_checks.verified_from` > 1 e
  non conta come verifica completa del giorno.
- T-214: evento `db.role_or_admin_changed` anche all'**inserimento** di una persona con ruolo di governo
  (`users_role_logged_insert`); l'evento porta l'utente del database di sessione (`dbSessionUser`, da `session_user`) e
  l'autore **dichiarato** dall'applicazione (`declaredActorId`, da `app.user_id`) con `actorVerified: false`: chi ha le
  credenziali di `agh_app` può dichiarare un autore falso, non può nascondere l'utente del database.
- Le origini delle persone esistenti prima della 0039 **non sono ricostruite**; contano le nomine già in
  `role_appointments` (chi le ha proposte).

**Giro 19: tetto agli eventi di sicurezza per transazione.** Il trigger `security_events_tx_limit` rifiuta una
transazione in cui i contatori di `security_events` salgono di più di 20 in tutto (in aggiunta al limite per singolo
aggiornamento della migrazione 0032).

### T-208: il giro automatico isola gli errori per oggetto (audit-0.10.2)

Il giro periodico (`src/jobs/deadlines.ts`, ogni 5 minuti) elabora ogni oggetto in un proprio **punto di salvataggio**
(`src/jobs/isolate.ts`): solleciti e scadenze delle attività, incidenti, comunicazioni, rinnovi dei contratti dei
fornitori, decadenze delle proposte senza chi decide, riassegnazioni, e ogni effetto con chiave (`deadline_events`).
Le parti mensili e i ricalcoli (sorveglianza, verifiche, indipendenza MVP3, verifica della catena) sono isolati per
sezione. Un errore annulla solo quell'oggetto: si registra in `job_item_failures` (giro, oggetto, categoria, messaggio
senza dati: niente query né parametri), si scrive l'evento `job.item_failed` (al primo fallimento, al terzo consecutivo e
al più una volta al giorno) e a fine giro un avviso a chi amministra la piattaforma e al CAIO («N scadenze non elaborate:
…»), urgente se un oggetto fallisce da 3 giri consecutivi. Quando l'oggetto torna a posto la riga si chiude da sola. Il
riepilogo: `GET /api/v1/jobs/failures` (CAIO e amministratore). La pulizia degli eventi di sicurezza è fuori dal giro
(una volta l'ora, dopo la scrittura di un evento) e un suo errore non blocca la richiesta.

`afterRollback` (T-207) serve solo nelle richieste HTTP: l'unico uso è il segnale di insistenza quando si supera il tetto
delle proposte, e le proposte le fanno solo persone. I giri automatici non propongono riduzioni; il loro equivalente è il
punto di salvataggio per oggetto descritto qui.

## Invio delle e-mail (migrazione 0043)

**Spento per impostazione predefinita.** Senza configurazione la piattaforma funziona come prima: gli avvisi restano
nella campanella e i collegamenti d'invito e di reimpostazione li vede chi li genera (o chi conferma, per i ruoli di
governo) e li consegna a mano. `GET /api/v1/auth/config` dice `emailEnabled: true|false` (nessun altro dettaglio).

**Accenderlo con un server SMTP** (in `backend/.env`, vedi `.env.example`):

```
SMTP_HOST=smtp.ente.example
SMTP_PORT=587            # 465 = TLS implicito
SMTP_USER=avvisi@ente.example
SMTP_PASSWORD=…
SMTP_FROM=avvisi@ente.example # solo l'indirizzo, senza nome né «<>»
SMTP_TLS=starttls        # starttls (predefinito) | implicit; «none» solo in sviluppo
APP_BASE_URL=https://governance.ente.example   # indirizzo dei collegamenti (predefinito AUTH_PUBLIC_BASE_URL)
```

TLS obbligatorio (STARTTLS richiesto o TLS implicito, TLS 1.2 o più, certificato sempre verificato); in produzione
l'avvio si ferma con `SMTP_TLS=none`, con `EMAIL_TRANSPORT=file`, con `APP_BASE_URL` non https o con limiti fuori misura.
Per lo sviluppo senza spedire niente: `EMAIL_TRANSPORT=file` (e `SMTP_FROM`), le e-mail finiscono come file di testo in
`EMAIL_FILE_DIR` (predefinito `./storage-mail`, esclusa da git: contiene i collegamenti d'accesso). Nei test l'invio
non si accende mai dall'ambiente e il trasporto SMTP non si può creare: si usa solo quello in memoria.

**Come funziona.**
- **Coda d'uscita** (`email_outbox`): la riga nasce nella stessa transazione dell'avviso o del collegamento; se la
  transazione si annulla, non parte niente. Il giro d'invio (`src/email/worker.ts`, ogni minuto nel processo del server,
  `EMAIL_WORKER=off` per fermarlo su una copia) prenota le righe in una transazione breve, spedisce fuori dal database e
  registra gli esiti: ritentativi dopo 1, 5, 15, 60 minuti, poi `failed` (evento `email.failed`); ogni tentativo non
  riuscito va in `job_item_failures` (giro `email.send`, si chiude quando l'e-mail parte) come per T-208.
- **Che cosa parte.** Preferenza della persona (`GET/PUT /api/v1/me/notification-preferences`, `{ email: 'urgent' |
  'daily' | 'all' | 'none' }`, predefinita `urgent`): urgenti subito; gli altri subito con `all`, in un riepilogo al
  giorno con `daily` (dopo le `EMAIL_DIGEST_HOUR`, ora di Roma), mai con `urgent`/`none`. Gli avvisi di **sicurezza**
  (nomine e ruoli, richieste sulle credenziali, accessi, riattivazioni, catena del registro) partono sempre, anche con
  `none`. Un avviso già letto nella piattaforma prima dell'invio non parte (salvo quelli di sicurezza).
- **Collegamenti d'invito e di reimpostazione.** Con l'invio acceso vanno **solo alla persona interessata**: la risposta
  ha `link: null, deliveredTo: 'email'` sia per chi invita sia per chi conferma. Proposta e conferma di una seconda
  persona, attese, legami d'origine e limiti degli inviti restano identici: cambia solo il canale. Il token sta nella
  coda cifrato (AES-GCM con la chiave dei segreti) e si cancella appena l'e-mail parte; se nel frattempo il collegamento
  è stato usato, annullato o sostituito, l'e-mail non parte. Il token resta monouso e con scadenza come prima.
- **Password dimenticata.** Risposta sempre `204`, identica per indirizzi esistenti e no; dopo la risposta, se l'account
  esiste, una conferma senza collegamento (al più una all'ora): il collegamento lo genera chi amministra, come prima.
- **Sicurezza dei testi.** Solo modelli fissi (`src/email/templates.ts`), testo semplice, mai HTML: «hai un avviso su
  un incidente» con il collegamento alla pagina; mai titoli o testi scritti dalle persone, racconti del Wizard o nomi
  di chi segnala. Oggetto su una riga (a capo e caratteri di controllo tolti), destinatario e mittente controllati
  (niente nomi, virgole, «<>», a capo: nessuna iniezione di intestazioni). Collegamenti da `APP_BASE_URL`, mai
  dall'intestazione Host. Ogni e-mail dice «perché ricevi questa e-mail».
- **Limiti.** `EMAIL_MAX_PER_RECIPIENT_HOUR` (20) e `EMAIL_MAX_PER_TENANT_HOUR` (500): oltre, l'e-mail aspetta 15 minuti
  (non si perde). I collegamenti d'accesso non contano: hanno già i limiti degli inviti.
- **Traccia.** Evento `email.sent` (o `email.failed`) nel registro dell'organizzazione con la persona e il tipo, mai il
  collegamento né l'indirizzo; gli errori SMTP diventano frasi fisse con il codice (mai il testo del server).
  `GET /notifications` ha `emailed: true` sugli avvisi mandati anche per e-mail.
- Giro da riga di comando (`npm run jobs:deadlines`): gli avvisi vanno in coda come quelli del server; li spedisce il
  server.

## Collegamenti con altri sistemi: avvisi verso la chat (migrazione 0046, col-0.1.0)

Versione minima: avvisi **in uscita** verso un canale della chat aziendale (Microsoft Teams, Slack). Niente in
ingresso, nessuna automazione: solo notifica. Presidio `integrations` («Collegamenti con altri sistemi», `GET /modules`
con la funzione `outbound_chat` solo se configurata). Codice in `src/connections/`, rotte in `src/routes/connections.ts`,
contratto in `docs/contratto-api-collegamenti.md` (sezione 15 per gli scostamenti).

- **Spento senza configurazione.** Variabili `OUTBOUND_*` in `.env.example`. In produzione serve
  `OUTBOUND_ENCRYPTION_KEY` dedicata (diversa da `AUTH_MFA_ENCRYPTION_KEY`), `simulated` è vietato e `APP_BASE_URL` deve
  essere https (controlli in `productionProblems`). In sviluppo, senza chiave dedicata, la chiave si deriva (HKDF) da
  quella dei segreti dell'accesso e l'invio è simulato (nessuna connessione).
- **Chi fa cosa.** Chiede l'amministratore degli accessi (con sessione vera serve un'autenticazione recente); decide
  Security o il CAIO, mai chi ha chiesto o modificato (SoD-COL-1, anche dal database); ogni cambio di indirizzo o un
  avviso in più riporta in bozza con nuova prova e nuova approvazione (SoD-COL-2); scollegano amministratore, CAIO e
  Security a un clic, anche a presidio spento (SoD-COL-4).
- **Indirizzo del canale = segreto.** Cifrato con AES-256-GCM (dati aggiuntivi legati a tenant e collegamento), mai
  restituito (solo «…dominio · …4 cifre»), mai nei log, negli eventi o negli errori. `agh_app` non può leggere le
  colonne cifrate: le legge solo la funzione `agh_connection_secret`, che registra ogni lettura
  (`integration.secret_read`). Scollegando, il cifrato si cancella.
- **Difesa dalle richieste verso indirizzi interni.** Solo https sulla porta 443, niente credenziali nell'indirizzo, niente
  IP, host esatto (dopo minuscole, punycode e punto finale) nell'elenco `OUTBOUND_ALLOWED_HOSTS`. Al momento dell'invio
  il server risolve il nome, rifiuta se anche un solo indirizzo è privato, loopback, link-local, metadati, IPv4 mappato
  o riservato, e si collega **all'indirizzo controllato** (nome nel TLS, certificato verificato): un cambio di DNS non
  serve. Nessun reindirizzamento seguito, 5 s per collegarsi, 10 s in tutto, risposta letta al più per 4 KB e mai
  restituita né registrata (solo una classe d'errore con frase fissa).
- **Testi.** Solo frasi fisse (`src/connections/texts.ts`): «C'è una decisione da prendere (Registro degli impieghi).
  Scadenza: …», con il collegamento da `APP_BASE_URL`. Mai titoli, nomi, racconti, nomi di impieghi. Avvisi di sicurezza
  sugli accessi, segnalazioni anonime, usi non autorizzati e avvisi sulle persone non escono mai.
- **Coda.** Riga in `outbound_deliveries` nella stessa transazione dell'avviso; invio fuori dalla transazione ogni
  minuto; 3 tentativi; dopo 3 fallimenti di fila il collegamento va in pausa (avviso a chi amministra e al CAIO) e si
  riprende solo con una prova riuscita. Limiti: 30 avvisi all'ora per collegamento (poi un solo «Ci sono altre N
  novità»), `OUTBOUND_MAX_PER_TENANT_HOUR` per organizzazione, 3 prove all'ora, 5 collegamenti. Errori isolati in
  `job_item_failures` (`connections.send`). Righe chiuse cancellate dopo 90 giorni.
- **Non provato qui:** un invio vero verso Teams o Slack (i test usano un trasporto finto e un risolutore DNS finto).

## Utenti demo (seed)

Modalità dimostrativa: header `X-Demo-User: <id>`. Variabile `AUTH_DEMO_MODE` (predefinita: accesa con
`NODE_ENV=development|test`, spenta altrove; `AUTH_MODE=demo` vale come richiesta esplicita). Fuori da sviluppo/test
serve anche `AUTH_DEMO_MODE_CONSENT=ACCETTO-UTENTI-DEMO-PUBBLICI`, altrimenti il server rifiuta di partire; senza
consenso è ammessa solo in ascolto su loopback. Con la modalità spenta `X-Demo-User` → 401 e `GET /api/v1/demo-users` → 404.

**Alfa S.p.A.** (`10000000-0000-4000-8000-000000000001`) — riproduce i mockup in `docs/design/`

| ID | Nome | Ruolo |
|---|---|---|
| `20000000-0000-4000-8000-000000000001` | Franco Serra | caio (vista dei mockup; owner di SmartHub Assist) |
| `20000000-0000-4000-8000-000000000002` | Laura Conti | compliance |
| `20000000-0000-4000-8000-000000000003` | Marco Rinaldi | system_owner (Analisi Documenti) |
| `20000000-0000-4000-8000-000000000004` | Giulia Moretti | system_owner (Selezione CV) |
| `20000000-0000-4000-8000-000000000005` | Sara Vitale | system_owner (Forecast Vendite) |
| `20000000-0000-4000-8000-000000000006` | Paolo Greco | security |
| `20000000-0000-4000-8000-000000000007` | Chiara Bassi | procurement |
| `20000000-0000-4000-8000-000000000008` | Elena Marchi | auditor |
| `20000000-0000-4000-8000-000000000009` | Davide Ruggiero | hr |
| `20000000-0000-4000-8000-000000000010` | Roberto Lombardi | board |

**Beta S.r.l.** (`10000000-0000-4000-8000-000000000002`) — per verificare l'isolamento

| ID | Nome | Ruolo |
|---|---|---|
| `20000000-0000-4000-8000-000000000101` | Anna Ricci | caio |
| `20000000-0000-4000-8000-000000000102` | Luca Bianchi | system_owner |
| `20000000-0000-4000-8000-000000000103` | Marta Gallo | compliance |
| `20000000-0000-4000-8000-000000000104` | Stefano Fontana | security |
| `20000000-0000-4000-8000-000000000105` | Irene Costa | procurement |
| `20000000-0000-4000-8000-000000000106` | Nicola Serra | auditor |
| `20000000-0000-4000-8000-000000000107` | Valeria Longo | hr |
| `20000000-0000-4000-8000-000000000108` | Franco De Luca | board |

Scenari del seed utili ai test (ID fissi in `src/seed/ids.ts`):

- **Gate non soddisfatto**: task `40000000-0000-4000-8000-000000000001` (Analisi Documenti, assegnato a Franco): manca la DPIA aggiornata → `approve` = 409.
- **Applicativo con due impieghi diversi**: "HR Tech Suite" (`60000000-0000-4000-8000-000000000002`) ospita *Selezione CV* (alto rischio, All. III 4a, utilizzatore) e *Risposte HR ai dipendenti* (rischio minimo).
- **Fatti da chiarire**: SmartHub Assist (screening DPIA non fatto → GDPR art. 35 "da determinare"); *Sintesi riunioni* `…008` in sperimentazione fino al 31/01/2027, ruolo AI Act non accertato.
- **Presidi**: Alfa ha attivi tutti i presidi; Beta solo `change_management` e `navigator` (ha un'attività "report al board" che non compare finché il presidio non viene attivato).
- **Segregazione**: task `40000000-0000-4000-8000-000000000007` (Laura, FRIA di Sistema 007 redatta da lei) e
  task `40000000-0000-4000-8000-000000000101` (Anna, tenant Beta, ha eseguito la rivalutazione) → `approve` = 403 `SEGREGATION_OF_DUTIES`.
- **Canarini**: `CANARY-ALFA-7f3c` (descrizione di Sistema 001 e titolo di un'evidenza), `CANARY-BETA-91d2` (nome di un sistema Beta).
- SmartHub Assist `30000000-0000-4000-8000-000000000014`, Analisi Documenti `…013`, Selezione CV `…011`, Risposte HR `…009`, Scoring affidabilità clienti `…007`.

Il seed è costruito sul 30 novembre 2026 (data dei mockup). Le scadenze sono date assolute: per riprodurre esattamente
le schermate in un altro giorno impostare `REFERENCE_DATE=2026-11-30` in `.env` (i test lo fanno già).

## Impostazioni dall'area amministrativa (giro 33, migrazione 0063, contratto 0.34.0)

Due impostazioni per organizzazione che l'**amministratore di sistema** (chi installa con `npm run setup` e gli
amministratori che nomina) gestisce dalla piattaforma invece che dal `.env`. Regole comuni in
`src/domain/admin-settings.ts`; rotte e campi esatti in `docs/contratto-api.md` §0.34.0.

- **Chiave dell'assistente del Wizard** — `GET/PUT/DELETE /wizard/assistant/key` (`src/routes/assistant-key.ts`,
  `src/wizard/assist/tenant-key.ts`). Precedenza: organizzazione → `ANTHROPIC_API_KEY` del server → forma guidata.
- **Posta in uscita** — `GET/PUT/DELETE /mail-settings`, `POST /mail-settings/test` (`src/routes/mail-settings.ts`,
  `src/email/tenant-mail.ts`). Avvisi e riepiloghi partono dalla posta dell'organizzazione se c'è, altrimenti da quella del
  server. Codici di attivazione **solo** dalla posta del server. Inviti e reimpostazioni (giro 34, contratto 0.35.0):
  dalla posta del server, oppure da quella dell'organizzazione **solo con il governo rigoroso degli accessi spento**
  (`accessLinkRoute`); consegna mai «pulita» e origine per chi ha impostato la posta; accendere la modalità rigorosa
  scarta quelli in coda. Con la posta attiva e la modalità predefinita «Password dimenticata?» spedisce direttamente un
  collegamento monouso (≤ 30 minuti, uno ogni 15 minuti per persona). Test: `test/giro34-access-mail.test.ts`.
- **Chi**: legge e cambia solo l'amministratore di sistema (CAIO e altri ruoli: 403). Cambiare vuole sessione vera,
  autenticazione recente e CSRF; nessuna seconda persona; evento nel registro (`assistant.key_set|key_removed`,
  `mail.settings_set|settings_removed|settings_tested`) e avviso di sicurezza a CAIO, Compliance e altri amministratori.
- **Segreti**: AES-256-GCM con `OUTBOUND_ENCRYPTION_KEY` (sottochiave per uso, `src/connections/platform-secret.ts`);
  colonne del cifrato non leggibili da `agh_app` (funzioni `agh_assistant_key_secret()`, `agh_mail_secret()`). In
  produzione senza `OUTBOUND_ENCRYPTION_KEY` il salvataggio risponde 409 (niente in chiaro). In sviluppo e nei test la
  chiave si deriva da quella dell'accesso, come per i collegamenti. Cambiare `OUTBOUND_ENCRYPTION_KEY` o
  `OUTBOUND_KEY_VERSION` rende illeggibili chiave e password salvate (`organizationKeyUnreadable`,
  `passwordUnreadable`): vanno reinserite.
- **Difese della posta**: host solo come nome, porte `MAIL_TENANT_ALLOWED_PORTS` (predefinite 25, 465, 587, 2525),
  indirizzi risolti tutti pubblici salvo i nomi in `MAIL_TENANT_PRIVATE_HOSTS`, connessione all'indirizzo controllato,
  TLS obbligatorio (STARTTLS richiesto o TLS diretto) con certificato verificato, tempi brevi, errori ridotti a codice.
- Il giro d'invio delle e-mail parte anche senza posta del server quando la piattaforma può cifrare (le organizzazioni
  possono avere la propria). Test: `test/giro33-admin-settings.test.ts` (solo chiavi finte, server SMTP finto locale).

## Wizard (modalità guidata, contratto 0.6.0)

Parte a regole del Wizard (`docs/analisi/08-wizard/08-specifica-di-costruzione.md`, tappe A0–A2). Nessuna chiamata a modelli.

- `src/wizard/wizard-bank.json`: banca delle domande **come dato versionato** (schede, righe, voci con chiavi stabili,
  condizioni «Quando» nel linguaggio delle regole del catalogo, mappatura risposta → fatti, deduzioni D-01…D-14 e D-12 bis,
  fatti rimandati). Validata all'avvio (`src/wizard/bank.ts`): una banca non valida ferma il server. Le versioni
  precedenti si conservano in `src/wizard/banks/wizard-bank-<versione>.json`; ogni sessione resta sulla sua versione.
- `src/wizard/engine.ts`: sessione **rigiocata** dalle risposte (ripresa dal punto esatto, correzioni); selezione delle
  schede, righe progressive, precedenza dei fatti. `src/wizard/rules/`: regole d'inquadramento (R-AI, R-CAT, R-ROL,
  R-GDPR, R-FAST, cancello delle persone, Allegato I prudente, scheda d'esame), funzioni pure dei fatti: il racconto non
  entra mai.
- `src/wizard/service.ts`, `src/routes/wizard.ts`: sessioni, invio con le regole di `POST /systems` e delle
  dichiarazioni, esame `wizard_review` con la condizione rigida `wizard_story_read`, rimando all'autore, possibile uso
  vietato (`wizard_prohibited`).
- Test: `test/wizard-engine.test.ts` (regole), `test/wizard-golden.test.ts` (replay delle 635 conversazioni di
  `wizard-eval/risultati/v31/golden.json`, CA-01), `test/wizard-api.test.ts` (API, CA-03…CA-12).
- Seed: Beta «Priorità dei reclami clienti» inviata e in attesa dell'esame di Marta Gallo; Alfa «Sintesi dei verbali di
  produzione» di Sara Vitale interrotta a metà.

## Wizard con il modello (contratto 0.8.0, sezione AD)

Il modello (Claude, `claude-opus-5-5`, SDK ufficiale `@anthropic-ai/sdk`) legge il racconto e i messaggi scritti e
propone fatti **con una citazione testuale**; il server scarta ciò che non ha citazione nel messaggio, i valori fuori
elenco, «nessuna persona», le citazioni prese da frasi-istruzione. Le proposte sono solo **suggerimenti evidenziati
sulle schede**: i fatti per le regole restano le risposte alle schede, l'esito lo calcola il motore, l'esame di
Compliance resta obbligatorio. Codice in `src/wizard/assist/` (`turn.ts` ciclo e validazione, `session.ts` stato,
tetti e sovrapposizione all'esito, `prompt.ts` istruzioni versionate, `tools.ts` strumenti `strict`, `text.ts`
oscuramento e istruzioni nascoste, `provider.ts` adattatore, `config.ts` accensione e tetti).

- 0.8.1: il modello non scrive testo alla persona (messaggi composti dal server), segnali solo tipo + citazioni,
  citazioni di almeno 3 parole, nessun suggerimento al ribasso, oscuramento di ogni testo inviato, prenotazione dei
  consumi e blocco dei turni nel database (`wizard_ai_budget`), tetti del server come massimi.
- 0.8.2: tetto giornaliero per persona (`wizard_ai_budget_user`), interruttore automatico per organizzazione nel
  database (`wizard_ai_circuit`), oscuramento esteso (NFKC, email camuffate, tessera sanitaria, numeri lunghi).
- 0.8.3 / banca 0.3.3: lavori diversi solo su conferma (Q-IMP-02), schede del progetto chieste una volta, «vale lo
  stesso?» dal secondo lavoro (`sameAs`); memoria sull'intera sessione (T-133). Misure: `test/wizard-uses.test.ts`
  (con `WIZARD_MEASURE_OUT=<file>` scrive il prima/dopo sul caso dell'utente e sulle 635 conversazioni del banco).
- **Accendere**: `npm run db:migrate` (migrazioni `0009_wizard_ai`, `0010_wizard_ai_budget`, `0011_wizard_ai_person`: senza le tabelle il server parte e resta guidato),
  `WIZARD_AI` non `off` e una chiave: dal giro 33 di preferenza quella dell'organizzazione, inserita
  dall'amministratore di sistema nell'area amministrativa (`PUT /api/v1/wizard/assistant/key`, vedi «Impostazioni
  dall'area amministrativa» sotto); in alternativa, per tutto il server, `ANTHROPIC_API_KEY` nell'ambiente (o nel proprio
  `.env`: una riga `ANTHROPIC_API_KEY=<la-tua-chiave>`, poi riavvio). **Spegnere**: `WIZARD_AI=off` (tutto il
  server) oppure, per un'organizzazione, `PATCH /api/v1/wizard/assistant/settings {"enabled": false}` (CAIO).
- Variabili: `WIZARD_AI_MODEL` (predefinito `claude-opus-5-5`), `WIZARD_AI_FALLBACK_MODEL` (`claude-opus-5`; vuoto =
  nessun ripiego), `WIZARD_AI_EFFORT` (`low`), `WIZARD_AI_TIMEOUT_MS` (45000), `WIZARD_AI_TURN_DEADLINE_MS` (90000),
  `WIZARD_AI_MAX_USD_SESSION` (3), `WIZARD_AI_MAX_CALLS_SESSION` (40), `WIZARD_AI_MAX_USD_TENANT_DAY` (50),
  `WIZARD_AI_MAX_CALLS_TENANT_DAY` (1000). I tetti per tenant si cambiano anche da API (CAIO).
- La chiave del server si legge solo da `process.env.ANTHROPIC_API_KEY`; quella dell'organizzazione solo dal database,
  cifrata, decifrata in memoria per il turno. Nessuna delle due va in log, errori, risposte o registro. Con
  `NODE_ENV=test` il fornitore reale non si crea mai: la suite usa un modello finto (`test/wizard-assist.test.ts`).
- Prova con il modello reale (a pagamento, dati inventati, database `agh_wizard` AZZERATO):
  `npx tsx scripts/wizard-ai-live.ts [--casi L01,L05]` (tetto della prova `WIZARD_LIVE_MAX_USD`, predefinito 4 $).

## MVP 2, tappa 1 — incidenti e azioni correttive (contratto 0.7.0, sezione AC)

Progetto: `docs/analisi/09-mvp2/01-incidenti-e-azioni.md`. Migrazioni `drizzle/0007_mvp2_incidents.sql` (tabelle) e
`0008_mvp2_security.sql` (RLS, permessi, trigger di immutabilità); schema in `src/db/schema-mvp2.ts`.

- Motore (`src/workflow/`): oggetto del percorso (`subject_type/subject_id`, `subjects.ts`), assegnatari `subject_user`,
  `role.exclude`, `first_of`, scadenze `due` (ore, giorni, gg lavorativi, politica), `escalation`, condizioni con `when`,
  effetti `set_subject`/`create_task`/`notify`/`cancel_workflow`/`start_workflow`, `segregationFromUsers`,
  `actionLabels`, motivi codificati. Le definizioni v1 restano valide. Percorso `incident` v2 in `definitions-incident.ts`.
- Dominio: `src/incidents/` (segnalazione, classificazione, contenimento, analisi in due testi, comunicazioni dovute,
  politica, indicatori), `src/actions/` (registro unico delle azioni), `src/notifications/` (notifiche in app con punto
  d'aggancio `registerNotificationSender` per le e-mail), `src/jobs/deadlines.ts` (orologio delle scadenze).
- L'orologio gira nel server ogni 5 minuti (lock consultivo per tenant; `DEADLINE_CLOCK=off` lo spegne; nei test è
  spento) oppure a mano: `npm run jobs:deadlines`.
- Aggiornare un database già popolato senza azzerarlo: `npm run db:migrate` e poi `npm run db:seed:mvp2` (idempotente).
- Test: `test/mvp2-incidents.test.ts`. Per non toccare `agh_test` si possono impostare `TEST_DATABASE_URL`,
  `TEST_DATABASE_ADMIN_URL` e `TEST_STORAGE_DIR`.

## MVP 2 — presidio «Sorveglianza umana» (sorv-0.2.2)

Contratto: `../docs/contratto-api-sorveglianza.md` (scostamenti dal mock in S.12). Migrazione
`drizzle/0018_mvp2_oversight.sql` (tabelle dei punti decisionali, incarichi, verifiche, dati mensili, versioni, basi dei
tempi, impostazioni; RLS per tenant, sola aggiunta su verifiche/dati/versioni, nessun DELETE per `agh_app`); schema in
`src/db/schema-oversight.ts`.

- Presidio `oversight` (attivazione con seconda approvazione, come gli altri); a presidio spento le rotte rispondono
  409 `MODULE_INACTIVE`.
- Dominio in `src/oversight/` (`rules.ts` regole pure: proposta di categoria, segnali, mese di riferimento; `service.ts`
  scritture e percorso a 4 passi `decision_point_setup`; `view.ts` viste; `hooks.ts` agganci al motore delle attività);
  rotte in `src/routes/oversight.ts`; condizione `oversight_check` in `src/workflow/conditions/oversight.ts`.
- Allarme sui dati mensili → azione «Verifica anticipata» (origine `oversight`) e attività urgente a chi può sospendere;
  promemoria mensile dei dati nell'orologio delle scadenze (`src/jobs/deadlines.ts`, scadenza il 10).
- Score `score-1.3.0` (componente «Sorveglianza umana» da «definito e operante») solo con il presidio attivo.
- Aggiornare un database già popolato senza azzerarlo: `npm run db:migrate` e poi `npm run db:seed:oversight`
  (idempotente, non cancella nulla; attiva il presidio in Alfa solo se non è mai stato impostato; Beta resta spento).
- Test: `test/mvp2-oversight.test.ts`.

### sorv-0.2.1 (correzioni T-174…T-179)

Migrazione `drizzle/0019_oversight_t174_t175.sql`: tabella `oversight_contributions` (chi ha progettato o verificato
ciascuna versione di un punto; sola aggiunta, RLS, riempita dai dati esistenti) e trigger degli incarichi che impedisce di
riaprire o allungare un incarico chiuso. Su un database esistente: `npm run db:migrate`.

- Separazione dei compiti: esclusi tutti i progettisti e (per l'approvazione) tutti i verificatori della versione in
  preparazione, non solo l'ultimo (T-174).
- Incarichi: nessuna fine nel passato, chiusi non riapribili, SoD ricontrollata (T-175); dati mensili al più 24 mesi
  indietro e non prima dell'attivazione (T-176); CSV con punto+mese ripetuto rifiutato per intero (T-177).
- Registro dell'impiego e dell'organizzazione filtrati con le regole di visibilità del presidio
  (`src/oversight/audit-visibility.ts`, T-178).
- Attivazione del presidio con seconda approvazione; policy interna leggibile (`GET /settings/oversight/internal-policy`,
  blocco `internalPolicy` in `GET /oversight`) e modificabile solo con conferma recente dell'identità
  (`REAUTH_REQUIRED`); quota sui documenti caricati (429 `UPLOAD_QUOTA_EXCEEDED`).
- Test: `test/sorv-021.test.ts`, `test/t179-config.test.ts`.

### sorv-0.2.2 (T-180 e residui)

Migrazione `drizzle/0020_oversight_t180.sql` (trigger SoD-7: stesso revisore primo e secondo rifiutato anche da
database). Approvazione senza persona ammessa custodita dal primo CAIO attivo (solo «Rimanda alla progettazione») e
ricalcolata a ogni giro delle scadenze o con `POST /decision-points/:id/recompute-approver`; al più 5 versioni dei dati di
uno stesso mese (409 `METRICS_VERSION_LIMIT`); in produzione tetto di 24 ore per `AUTH_LOCK_MAX_SECONDS` e
`AUTH_FAILURE_WINDOW_SECONDS` e avvio rifiutato con `sslmode=disable` verso un database non locale; elisione davanti alle
date in tutte le risposte (`src/util/dates.ts`, hook `preSerialization`). Test: `test/sorv-022.test.ts`.

## MVP 2 — presidio «Verifiche indipendenti» (audit-0.2.0)

Contratto: `../docs/contratto-api-verifiche.md` (scostamenti dal mock in V.14, coinvolgimenti ricavabili in V.15).
Migrazione `drizzle/0021_mvp2_assurance.sql` (piani e righe, verifiche, squadra, dichiarazioni, criteri, esiti, documenti,
richieste di prove, rilievi, coinvolgimenti registrati; RLS per tenant con `FORCE`; sola aggiunta su squadra,
dichiarazioni, esiti, documenti e coinvolgimenti; criteri bloccati dopo la comunicazione, rapporto e rilievi emessi
immutabili, perimetro del piano senza cancellazione: tutto anche con trigger; colonne `effectiveness_*` sui punti
decisionali); schema in `src/db/schema-assurance.ts`.

- Presidio `assurance` (attivazione con seconda approvazione); a presidio spento le rotte rispondono 409 `MODULE_INACTIVE`.
- Dominio in `src/assurance/`: `rules.ts` (etichette, termini, pesi versione 1, limiti), `model.ts` (il «mondo» del
  presidio caricato per tenant: indipendenza sul registro, priorità, copertura, divario, permessi), `service.ts`
  (scritture), `view.ts` (viste e `nextStep`), `hooks.ts` (agganci al motore delle attività, visibilità, vista delle
  azioni), `jobs.ts` (escalation dei rilievi senza decisione, accettazioni del rischio scadute, nel giro delle
  scadenze); rotte in `src/routes/assurance.ts`; condizione `assurance_check` in `src/workflow/conditions/assurance.ts`.
- Rilievi = azioni del registro unico (`originType: 'audit_finding'`, stato iniziale `awaiting_decision`).
- Collegamenti: verifica anticipata della Sorveglianza → verifica di effettività; rapporto → `effectiveness` sul punto e
  `provenance: independently_verified` dell'indicatore; voci del presidio nei registri filtrate per visibilità.
- Aggiornare un database già popolato senza azzerarlo: `npm run db:migrate`, `npm run db:seed:oversight` e poi
  `npm run db:seed:assurance` (idempotente, non cancella nulla; attiva il presidio in Alfa solo se non è mai stato
  impostato; Beta resta spento). La storia dimostrativa arriva al 2 dicembre 2026.
- Test: `test/mvp2-assurance.test.ts`.

### audit-0.4.0 / sorv-0.3.0 (T-189, T-190, T-191 e residui)

Contratto: `../docs/contratto-api-verifiche.md` V.17 e `../docs/contratto-api-sorveglianza.md` S.13 (con l'elenco di ciò
che cambia per il frontend), `../docs/contratto-api-auth.md` (seguito della disattivazione). Migrazione
`drizzle/0023_t189_t191.sql`: il giro di progettazione avanza solo con il rimando (trigger); stato, decisione,
osservazione e richiesta di revoca dei coinvolgimenti con regole a due persone nel trigger; esclusione senza dichiarazione
per chi è in conflitto; unicità della verifica anticipata solo tra le verifiche non annullate; `engagement_id` delle righe
di un piano approvato protetto; `recurrence_count` / `recurrence_escalated_at` dei rilievi (trigger: +1, una volta).

- T-190: chi ha progettato o verificato in un giro qualsiasi della versione non approva mai; senza approvatore ordinario
  approva il vertice (riserva, detto nella storia e nel prossimo passo; riepilogo `GET /decision-points/:id/approval-brief`);
  senza vertice ammesso il CAIO custode può solo rimandare.
- T-189: coinvolgimenti registrati per altri nascono «proposti» e contano dopo la conferma di una seconda persona (CAIO
  non in conflitto, altrimenti vertice); l'auto-dichiarazione conta subito; revoca a due persone; osservazione
  dell'interessato; tetto di 10 pendenti. Un coinvolgimento effettivo riapre l'indipendenza delle verifiche aperte. Chi
  conduce escluso o disattivato: la verifica passa a un altro auditor (si annulla solo se non c'è nessuno, segnalato a CAIO
  e vertice; la verifica anticipata torna da fare). Attività del vertice per accettazione del rischio, conferme e
  ricorrenze.
- T-191: la disattivazione chiude gli incarichi di revisione («manca un revisore attivo»), riassegna le attività di
  sorveglianza e verifiche e segnala quelle degli altri presìdi (`assignee_inactive`, voce `user.deactivation_followup`);
  alla riattivazione di un presidio il ricalcolo si rifà. La riattivazione di una persona non restituisce nulla.
- Residui: criteri quasi-duplicati (NFKC, confondibili, parole in ordine diverso); alla terza ricorrenza il rilievo sale
  al CAIO o al vertice; `pg-connection-string` dichiarata in `package.json`.
- Test: `test/t189-t191.test.ts` (più `audit-030`, `sorv-021`, `sorv-022` aggiornati alle regole nuove).

### audit-0.3.0 / sorv-0.2.3 / auth-0.1.5 (T-181…T-188 e osservazioni del revisore)

Contratto: `../docs/contratto-api-verifiche.md` V.16 (con l'elenco di ciò che cambia per il frontend),
`../docs/contratto-api-sorveglianza.md` S.13, `../docs/contratto-api-auth.md` (disattivazione). Migrazione
`drizzle/0022_assurance_t183_t188.sql`: `has_other_links` ed esito `to_assess` sulle dichiarazioni, valutazioni
d'indipendenza in sola aggiunta, stato `cancelled` per verifiche e richieste di prove, revoca motivata dei coinvolgimenti
(unica modifica ammessa, da trigger), `catalog_ref` sui criteri, piano approvato immutabile e righe solo nel piano in
bozza (trigger), `design_round` su punti decisionali e contributi, colonna `active` degli utenti aggiornabile da `agh_app`.

- T-181: il rimando del custode apre un nuovo giro di progettazione (superato da T-190: i contributi contano in tutti i giri).
- T-182: indirizzi del database analizzati con `pg-connection-string` (dichiarata in `package.json`, stessa versione di `pg`); in produzione TLS
  esplicito verso host non locali (vedi `.env.example`).
- T-183: dichiarazione con `hasOtherLinks`, valutazione dei legami (CAIO senza conflitti o vertice), registro dei
  coinvolgimenti con revoca (`/audit/involvements`).
- T-184: i criteri di legge non si tolgono (restano in coda, `retainedLegalKeys`).
- T-185: accetta il rischio solo chi non è in conflitto (SoD-AUD-4), altrimenti il vertice.
- T-186: «ricorrente» sul rilievo riapre la stessa azione e marca il rilievo ricorrente.
- T-187: scritture serializzate (lock di piano, verifica, rilievo prima di leggere; quota upload sotto lock); i
  conflitti rispondono 409.
- T-188: la non pertinenza si propone in modo atomico.
- Disattivare un utente lo toglie da approvatori, assegnatari e verificatori (`src/domain/assignments.ts`); piano
  «corrente», perimetro aggiornabile (`POST /audit/plans/:id/perimeter/refresh`), corpo della verifica con una sola
  origine.
- Test: `test/audit-030.test.ts`.

## Struttura

```
src/
  app.ts, server.ts, config.ts      bootstrap Fastify, header di sicurezza, gestione errori, avvio fail-closed
  auth/                             AuthProvider (UNICO punto da sostituire per l'SSO: auth/index.ts), permessi per ruolo
  db/schema.ts, client.ts           schema Drizzle; withTenant() = transazione con app.tenant_id (RLS)
  audit/audit.ts                    scrittura eventi append-only (nella stessa transazione della modifica)
  storage/                          EvidenceStorage (interfaccia) + LocalDiskStorage; validazione file (magic bytes)
  workflow/definition-schema.ts     schema zod di una definizione di workflow (dati)
  workflow/definitions.ts           definizioni incluse: onboarding (8 passi), modifica rilevante (6), incidente (7), Shadow AI (6)
  workflow/gates.ts                 registro dei tipi di condizione (gate con nome valutati lato server)
  workflow/engine.ts                motore generico: avvio, passi, avanzamento, decisioni, segregazione, effetti
  catalog/                          caricamento e validazione di tassonomia.json, installazione del catalogo nel tenant
  domain/                           motore di applicabilità a tre valori, catena di conformità, score, presidi, attenzione
  routes/                           endpoint REST
  seed/                             seed dei due tenant
drizzle/                            migrazioni (0000 schema, 0001 trigger append-only + permessi + RLS)
test/                               unit + integrazione con PostgreSQL reale
```

## Scelte che contano

- **Impieghi, non applicativi** (U1): ogni riga del registro (`/systems`) è un impiego con codice stabile (immutabile e mai
  riassegnato: trigger nel DB, nessuna cancellazione), ruolo AI Act con data di verifica, eventuale applicativo ospitante,
  stato `pilot` con scadenza.
- **Obblighi dal catalogo** (U2): le regole del catalogo si valutano sui fatti del profilo con logica a tre valori; un fatto
  ignoto dà un obbligo "da determinare" che conta come non coperto; gli obblighi non ancora in vigore sono `not_due`; ogni
  impiego conserva la versione dei criteri con cui è stato valutato e gli obblighi si ricalcolano quando cambiano ruolo,
  categoria o fatti. Il rischio organizzativo (`riskLevel`) non determina gli obblighi.
- **Presidi** (U12): registro, classificazione ed evidenze sempre attivi; gli altri si attivano per tenant (`PATCH /modules/:key`,
  solo CAIO). Ciò che non è attivo non genera attività, workflow visibili né voci nello score.

- **Isolamento per tenant**: `tenant_id NOT NULL` su ogni tabella di dominio; ogni query filtra per il tenant della sessione;
  in più Row-Level Security (`FORCE`) con `app.tenant_id` impostato per transazione e utente applicativo `agh_app` non superuser.
  Risorse di altri tenant e ID malformati → 404.
- **Workflow come dati**: la definizione (passi, ruoli, gate, azioni ed effetti) è validata con zod e salvata in
  `workflow_definitions` per tenant; il motore la legge da lì. Nuovo workflow = nuova definizione. I gate sono condizioni
  con nome (`evidence_since_start`, `all_chains_complete`, `segregation_of_duties`, …); le condizioni possono essere rigide
  o condizionabili (`waivable`).
- **Gate e segregazione**: verificati nella stessa transazione della transizione, con `SELECT … FOR UPDATE` sul task
  (due decisioni concorrenti: una sola riesce). La segregazione usa dati persistiti (chi ha completato i passi, chi ha caricato).
- **Registro append-only**: trigger che rifiuta UPDATE/DELETE/TRUNCATE (anche per il proprietario) e `agh_app` con soli
  INSERT/SELECT su `audit_events`. I tentativi respinti per segregazione sono registrati.
- **Governance score**: calcolato a ogni richiesta dai dati, con regole versionate (`score-1.1.0`, pesi di
  `docs/analisi/03-governance-score.md`, obblighi contati per istanza in vigore); se lo snapshot del mese precedente è stato
  calcolato con altre regole, il confronto non viene mostrato e `changeReasons` lo dichiara.
- **Evidenze**: tipo dai magic bytes (PDF, DOCX, XLSX, PNG, JPEG, TXT, CSV), max 25 MB, nome di archiviazione generato dal
  server, SHA-256 e versione calcolati dal server, file mai sovrascritti.
- **Navigator**: solo record di esempio; accettare una proposta non modifica dati di governance.

### audit-0.5.0 / sorv-0.3.1 / auth-0.1.6 (T-192, T-193, T-194, T-195 e residui)

Contratto: `../docs/contratto-api-verifiche.md` V.18, `../docs/contratto-api-sorveglianza.md` S.13 (sorv-0.3.1) e
`../docs/contratto-api-auth.md` (auth-0.1.6), con l'elenco di ciò che cambia per il frontend. Migrazione
`drizzle/0024_t192_t195.sql`: stato `suspended` della verifica con `suspended_at/from/reason`; `cancelled_by` e
`cancellation_reason` (trigger: si annulla solo con decisione motivata, prima del rapporto, e non si riapre); tabella
`audit_involvement_contests` (sola aggiunta, RLS); la `version` di un punto decisionale avanza solo con l'approvazione e i
controlli del trigger sono a prova di NULL.

- T-192: coinvolgimenti dedotti solo da atti propri della persona (`DERIVED_SOURCES` in `src/assurance/rules.ts`), mai da
  nomine; conflitti con fonte, atto, data, oggetto e contestazione (`POST /audit/involvements/contests`); auditor mai
  assegnabili (400 `AUDITOR_NOT_ASSIGNABLE`) e chi è in squadra di una verifica aperta o pianificata non riceve ruoli
  operativi sull'impiego (409 `AUDIT_TEAM_MEMBER_NOT_ASSIGNABLE`): `src/domain/operational-guard.ts`, su tutte le rotte di
  assegnazione.
- T-193: chi conduce esce → passaggio a un altro auditor o sospensione (mai annullamento d'ufficio); ripresa alla
  riattivazione o con un nuovo auditor indipendente; annullamento con `POST /audit/engagements/:id/cancel` (CAIO non in
  conflitto, altrimenti vertice); disattivazione in conflitto di interessi segnalata al vertice.
- T-194: «Manca chi può farlo» su ogni attività rimasta a una persona disattivata (`assigneeMissing` in `/tasks`); le
  attività tornano alla riattivazione.
- T-195: `GET /oversight/board-fallbacks`, `GET /audit/board-decisions`, indicatori I-SOR-5 e I-VER-5, `boardFallback`
  nella dashboard.
- Residui e segnalazioni del frontend: tetto di 30 autodichiarazioni; ordinamenti per data con spareggio per id (Wizard
  compreso); testo dell'esclusione di chi conduce; chi ha un'attività su un rilievo o una verifica la legge; titoli delle
  attività senza segnaposto vuoti.
- Test: `test/t192-t195.test.ts` (più `t189-t191` e `mvp2-oversight` aggiornati alle regole nuove).
