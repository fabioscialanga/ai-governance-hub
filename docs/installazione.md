# Installare AI Governance Hub

*English version: [installazione.en.md](installazione.en.md)*

Questa guida porta da zero a un'organizzazione pronta a lavorare: installazione con Docker, primo account, prime
persone e primi presidi. Non serve conoscere il codice.

> **Prima di usarlo con dati veri.** Il progetto ha avuto solo verifiche di sicurezza **interne** (vedi
> [`docs/sicurezza/`](sicurezza/)); **non** ha avuto un test di sicurezza esterno e indipendente. **Non usarlo con dati
> reali o in produzione** senza una tua verifica di sicurezza, una tua configurazione e una tua valutazione legale.
> L'installazione descritta qui va bene per provarlo sulla tua macchina con dati inventati.
>
> **Stato di questa installazione:** costruzione delle immagini, avvio, primo avvio e primo accesso con secondo fattore
> sono stati provati su una macchina di sviluppo. Gli irrigidimenti aggiunti dopo quella prova (file system di sola
> lettura, capacità tolte, limiti di memoria) e il controllo delle migrazioni all'avvio sono stati controllati solo a
> secco (configurazione valida). Una prova da capo su una macchina pulita non è ancora stata fatta. Se qualcosa non va,
> la sezione «Problemi frequenti» e una segnalazione aiutano.

---

## 1. Che cosa serve

| Che cosa | Perché | Note |
|---|---|---|
| **Docker** con Docker Compose (versione 2) | fa girare database, server e pagine web | Windows e macOS: Docker Desktop. Linux: Docker Engine con il plugin `compose` |
| **Node.js 20 o successivo** | solo per lo script che genera le chiavi (`scripts/setup-env.mjs`) | non servono altri pacchetti |
| Circa **3 GB di memoria libera** durante la prima costruzione | la costruzione delle immagini installa le dipendenze | poi ne basta meno |
| Un **browser recente** (Chrome, Edge o Firefox) | per usare l'applicazione | vedi «Problemi frequenti» per Safari |
| Un'**app di autenticazione** sul telefono (es. una qualsiasi app TOTP) | il secondo fattore è obbligatorio per chi amministra e per i ruoli di governo | |

Le porte usate sulla tua macchina: solo **8480** (le pagine web), legata a `127.0.0.1`, cioè raggiungibile solo da
questa macchina. Database e server non sono raggiungibili da fuori. Se la 8480 è occupata, la cambi al passo 3.

---

## 2. Installazione rapida con Docker

1. **Scarica il progetto** (con `git clone https://github.com/fabioscialanga/ai-governance-hub.git` oppure scaricando l'archivio zip e
   scompattandolo).
2. **Apri un terminale nella cartella del progetto** (quella che contiene `docker-compose.yml`).
3. **Genera le chiavi segrete**:

   ```bash
   node scripts/setup-env.mjs
   ```

   Crea il file `.env` con password del database, chiave del secondo fattore e chiave di cifratura dei segreti
   salvati dalla piattaforma (`OUTBOUND_ENCRYPTION_KEY`), tutte **casuali**. Non le stampa e non
   sovrascrive mai un `.env` che c'è già. Opzioni: `--porta 8481` per un'altra porta,
   `--indirizzo https://governance.esempio.example` per un server raggiungibile da altri (vedi sezione 8).

   **Conserva una copia sicura del file `.env`**: senza le sue chiavi non si leggono più il database e i secondi
   fattori salvati.
4. **Avvia tutto**:

   ```bash
   docker compose up -d --build
   ```

   La prima volta ci vogliono diversi minuti (si costruiscono le immagini). Il comando avvia il database, applica le
   migrazioni (da sole **solo** la prima volta, sul database vuoto: negli aggiornamenti si lanciano a mano, sezione 7),
   poi avvia il server e infine le pagine web.
5. **Controlla che sia tutto acceso**:

   ```bash
   docker compose ps
   ```

   `aigh-db`, `aigh-backend` e `aigh-web` devono essere `running (healthy)`; il servizio `admin` compare come
   terminato (exited 0): è normale, ha solo controllato (e la prima volta applicato) le migrazioni. Apri **http://localhost:8480**: vedi la pagina di
   accesso. Non hai ancora un account: lo crei nel passo successivo.

---

## 3. Primo avvio e primo account

Chi installa è l'**amministratore del sistema** (nell'applicazione il suo ruolo si chiama «Amministratore degli
accessi»: gestisce persone e accessi, non prende decisioni di governo). Il CAIO e gli altri ruoli si creano dopo,
dall'applicazione.

6. **Crea l'organizzazione e il tuo account**:

   ```bash
   docker compose run --rm admin npm run setup
   ```

   Il comando fa quattro domande:

   - **nome dell'organizzazione**;
   - **il tuo nome e cognome** e **la tua e-mail**: diventi l'amministratore del sistema;
   - **quanti impieghi di AI** pensi che usi l'organizzazione: una stima va bene, serve solo a misurare quanto del
     registro è completo. Se non lo sai premi Invio: vale **10**, segnato come «valore predefinito, da rivedere».
     *Oggi questo numero non si cambia ancora dall'applicazione* (è un lavoro segnalato).

   Il **Wizard** (il percorso guidato per inquadrare un progetto rispetto all'AI Act) si accende da solo; gli altri
   presidi li accende poi il CAIO.

   Alla fine il comando stampa il tuo **collegamento d'invito**. Compare **una sola volta** e non è salvato da nessuna
   parte (nel database c'è solo la sua impronta): copialo subito. Vale 72 ore.

   Senza domande (per esempio in uno script):

   ```bash
   docker compose run --rm admin npm run setup -- --organizzazione "Esempio S.p.A." --nome "Ada Esempio" \
     --email ada@esempio.example --non-interattivo
   ```

   Altre opzioni (`--aiuto` per l'elenco): `--impieghi-attesi <numero>`, `--presidi <elenco>`, e
   `--vertice-nome`/`--vertice-email` per creare dalla console anche il primo membro del vertice. Il suo collegamento
   esce sullo stesso terminale del tuo: **consegnaglielo di persona e non usarlo tu**. Il membro del vertice creato così
   **non** amministra gli accessi e, poiché i due collegamenti sono passati dalla stessa mano, con la doppia conferma
   accesa (sezione 4) non vale come seconda persona per le tue richieste per 12 mesi (né tu per le sue): per la doppia
   conferma servono altre persone create dall'applicazione.

   Rieseguire il comando è sicuro: se l'organizzazione esiste già con un amministratore, lo dice e non cambia nulla.
   Usa sempre `--rm`: il contenitore del comando viene cancellato con il suo output.

L'invio delle e-mail è spento in partenza: i collegamenti per le persone che aggiungerai li vedi tu nell'applicazione e
li consegni a mano. Gli **avvisi per e-mail** li puoi accendere dopo dall'applicazione (sezione 4, «Impostazioni
dell'amministratore»): da quel momento anche inviti e reimpostazioni partono per e-mail.

---

## 4. E adesso? Dalla prima persona all'organizzazione operativa

### Cosa fare, in ordine

7. **Apri il collegamento nel browser.**
8. **Scegli la password** (almeno 12 caratteri, non una password comune) e **attiva il secondo fattore**: inquadri il
   codice QR con l'app di autenticazione e scrivi il codice di 6 cifre. Conserva i **codici di recupero** che ti
   vengono mostrati.
9. **Crea le altre persone dall'applicazione**, CAIO compreso: pagina **Utenti e accessi**. Ruoli e accessi valgono
   subito; il collegamento d'invito lo ricevi tu e lo consegni (o arriva per e-mail, se la posta è configurata).

### I ruoli in due righe

| Ruolo | Che cosa fa |
|---|---|
| Amministratore del sistema («Amministratore degli accessi») | crea le persone e assegna i ruoli; non decide sulla governance |
| CAIO (responsabile dell'AI) | accende i presidi, decide sui rischi, coordina |
| Compliance | conferma gli inquadramenti AI Act, esamina le prove, fa da seconda persona su molte decisioni |
| Vertice | riceve le relazioni, decide quando nessun CAIO può; con la doppia conferma accesa conferma le nomine |
| System owner, Security, Procurement, HR | lavorano sugli impieghi, le prove, i fornitori, le persone |
| Auditor | conduce le verifiche indipendenti |

### Doppia conferma degli accessi: un'opzione, spenta in partenza

Di base l'amministratore crea le persone e assegna i ruoli (anche CAIO, Compliance, vertice, auditor) con **effetto
immediato**, come in qualsiasi applicazione. Ogni atto resta nel registro e, quando qualcuno riceve un ruolo di governo
o l'amministrazione, gli altri amministratori e i ruoli di governo sono avvisati. Restano sempre: secondo fattore,
nessuno agisce sul proprio account, almeno un amministratore attivo, separazione dei compiti nelle decisioni di governo.

Quando l'organizzazione ha almeno due persone fidate puoi accendere, in **Utenti e accessi**, il **governo rigoroso
degli accessi**: da quel momento nomine ai ruoli di governo, amministrazione e credenziali di chi governa vogliono la
conferma di una seconda persona. Si accende in un clic; per spegnerlo serve di nuovo una seconda persona (o un'attesa
di 72 ore se nessuno può confermare).

Le regole complete: [`docs/sicurezza/09-chi-da-potere-a-chi.md`](sicurezza/09-chi-da-potere-a-chi.md).

### Poi si comincia

1. Quando il CAIO è entrato, apre **Presidi attivi** e accende quelli che servono. Modifiche rilevanti, incidenti,
   fornitori e relazione al vertice si accendono subito; **sorveglianza umana, verifiche indipendenti e usi non
   autorizzati** chiedono la conferma di una seconda persona (Compliance la riceve tra le sue attività).
2. Un system owner, Compliance o il CAIO apre il **Wizard** e racconta il primo progetto, oppure censisce il primo
   impiego in **Impieghi AI**. Compliance conferma l'inquadramento proposto.

### Cose da sapere

- **DPO**: la designazione del responsabile della protezione dei dati (serve per alcune funzioni sulle persone) la
  decide il vertice o un CAIO non legato a chi la propone.
- **Perimetro**: il numero di impieghi attesi indicato al primo avvio (o il valore predefinito 10) lo cambia poi il CAIO
  o il vertice dall'applicazione, con una motivazione che resta nel registro.
- **Impostazioni dell'amministratore** (le vedi e le cambi solo tu e gli altri amministratori di sistema; entrambe
  facoltative, compaiono nei «Primi passi»):
  - **Assistente del Wizard** — facoltativo e a pagamento: senza chiave il Wizard funziona in forma guidata. Per
    accenderlo apri **Configurazione › Assistente del Wizard** e incolla la chiave del fornitore del modello (inizia di
    solito con `sk-ant-`). La chiave resta cifrata sul server: dopo il salvataggio nessuno la può rileggere, nemmeno
    tu; puoi solo sostituirla o toglierla. Costi: li paga l'account della chiave; la piattaforma ha tetti di spesa per
    sessione, per persona e per giorno, che il CAIO può abbassare. Che cosa esce: il testo che le persone scrivono nel
    Wizard, con indirizzi e-mail, codici e numeri lunghi riconoscibili oscurati prima dell'invio, va al fornitore del modello.
  - **Posta in uscita** — apri **Configurazione › Posta in uscita**, scrivi server, porta (di solito 587 con
    «starttls» o 465 con «tls»), utente, password e mittente, salva e premi **Prova**: arriva un messaggio al tuo
    indirizzo. Da lì partono gli avvisi per e-mail alle persone (ognuna sceglie quali ricevere in «Il mio accesso»).
    Anche inviti e reimpostazioni della password partono da qui, e «password dimenticata» manda da sola il
    collegamento. Fa eccezione la doppia conferma accesa: lì restano consegnati a mano, perché chi sceglie il server di
    posta potrebbe leggerli. Se cambi o togli la posta, i collegamenti non ancora partiti vanno rigenerati. Il server di posta deve avere un indirizzo pubblico; per un server
    interno chi gestisce la macchina deve elencarne il nome in `MAIL_TENANT_PRIVATE_HOSTS`.
  - In alternativa, per tutto il server, la chiave dell'assistente si può ancora mettere nel file `.env`
    (`ANTHROPIC_API_KEY=<la-tua-chiave>`, poi `docker compose up -d`): vale per le organizzazioni che non hanno una
    chiave propria.
  - Se l'area amministrativa dice che manca la chiave di cifratura, vedi la sezione 7 (installazioni fatte prima di
    questa versione).

---

## 5. Uso di tutti i giorni

| Che cosa | Comando |
|---|---|
| Fermare (i dati restano) | `docker compose stop` |
| Riavviare | `docker compose start` |
| Vedere i messaggi del server | `docker compose logs --tail 100 backend` |
| Verificare la catena del registro | `docker compose run --rm admin npm run audit:verify -- --tenant all` (uscita 0 = integra, 2 = rotta, 1 = errore) |

`docker compose down` toglie i contenitori ma **non** i dati. **Non usare `docker compose down -v`**: cancella i
volumi, cioè database e file caricati.

---

## 6. Copia di sicurezza

I dati stanno in due volumi: `aigh-dbdata` (database) e `aigh-uploads` (file caricati). Più il file `.env`.

```bash
# 1. database (formato compresso di pg_dump), copiato poi nella cartella corrente
docker compose exec db sh -c 'PGPASSWORD="$POSTGRES_PASSWORD" pg_dump -U agh_owner -Fc -f /tmp/agh.dump agh'
docker compose cp db:/tmp/agh.dump ./copia-agh.dump
docker compose exec db rm /tmp/agh.dump

# 2. file caricati
docker compose cp backend:/data/storage ./copia-file
```

Poi metti al sicuro `copia-agh.dump`, la cartella `copia-file` e una copia di `.env`, in un posto diverso dalla
macchina. I comandi funzionano uguali su Windows (PowerShell), macOS e Linux.

---

## 7. Aggiornare a una versione nuova

Le migrazioni del database partono da sole **solo la prima volta** (database vuoto). Su un database già in uso non
partono mai da sole: se la versione nuova ne ha, il servizio `admin` si ferma con un messaggio che le elenca e il
server non parte finché non le applichi tu, dopo la copia di sicurezza.

1. **Copia di sicurezza** (sezione 6). Non saltarla.
2. Scarica la versione nuova (`git pull`, oppure scompatta il nuovo archivio sopra la cartella **tenendo il tuo
   `.env`**).
3. Leggi le note della versione, se ci sono passi in più (per esempio una conversione dei dati).
   **Installazioni fatte prima della 0.34.0**: per salvare la chiave dell'assistente e la posta dall'area
   amministrativa serve la chiave di cifratura nel `.env`. Aggiungila così, nella cartella del progetto (non stampa
   nulla e non tocca le altre righe):

   ```bash
   node -e "const f='.env',fs=require('fs');if(/^OUTBOUND_ENCRYPTION_KEY=./m.test(fs.readFileSync(f,'utf8')))process.exit(0);fs.appendFileSync(f,'\nOUTBOUND_ENCRYPTION_KEY='+require('crypto').randomBytes(32).toString('hex')+'\n')"
   ```

   Conservala con le altre chiavi: se si perde, basta reinserire chiave dell'assistente e password della posta.
4. Ricostruisci le immagini e prova ad avviare:

   ```bash
   docker compose up -d --build
   ```

   Se ci sono migrazioni nuove, `docker compose logs admin` mostra «questa versione ha N migrazioni da applicare» e
   l'elenco: è il comportamento voluto.
5. **Applica le migrazioni** (solo dopo la copia del passo 1) e riavvia:

   ```bash
   docker compose run --rm admin npm run db:migrate
   docker compose up -d
   ```

6. Controlla con `docker compose ps` che tutto sia `healthy` e verifica il registro:
   `docker compose run --rm admin npm run audit:verify -- --tenant all`. Se `db:migrate` finisce con un errore, non
   insistere prima di aver capito: leggi il messaggio e, se serve, torna indietro come qui sotto.

**Tornare indietro** (con la versione precedente del codice e la copia fatta al passo 1):

```bash
docker compose stop backend web
docker compose cp ./copia-agh.dump db:/tmp/agh.dump
docker compose exec db sh -c 'PGPASSWORD="$POSTGRES_PASSWORD" pg_restore -U agh_owner -d agh --clean --if-exists /tmp/agh.dump'
docker compose up -d
```

---

## 8. Un server raggiungibile da altri

L'installazione così com'è risponde solo su `http://localhost`. Per farla usare da altre persone:

1. metti davanti un **proxy con HTTPS** (Caddy, nginx, il bilanciatore dell'ente) che inoltri a
   `http://127.0.0.1:8480` e aggiunga `Strict-Transport-Security`;
2. genera il `.env` con l'indirizzo vero: `node scripts/setup-env.mjs --indirizzo https://governance.esempio.example`
   (oppure cambia `AGH_PUBLIC_URL` in un `.env` esistente e riavvia);
3. lascia `AGH_WEB_BIND=127.0.0.1` se il proxy è sulla stessa macchina.

Con un proxy davanti tutte le richieste arrivano al server con l'indirizzo del proxy: i limiti per indirizzo (tentativi
di accesso) valgono per tutti insieme. È prudente, ma va saputo. Le altre impostazioni di produzione (e-mail, limiti,
proxy fidati) sono descritte in [`backend/README.md`](../backend/README.md); i valori si aggiungono al servizio
`backend` con un file `docker-compose.override.yml`, mai mettendo le credenziali del proprietario del database nel
servizio `backend`.

---

## 9. Recuperare l'amministratore chiuso fuori

Password dimenticata, telefono del secondo fattore perso, account bloccato: dalle API nessuno può sbloccare sé stesso.
Lo fa chi gestisce il server, con le credenziali del proprietario del database:

```bash
docker compose run --rm admin npm run auth:create-admin -- --tenant "Nome esatto dell'organizzazione" \
  --email ada@esempio.example
# telefono perso: aggiungi --reset-mfa (azzera il secondo fattore)
```

Il comando riattiva l'account, chiude le sue sessioni, revoca i dispositivi riconosciuti, annulla i collegamenti
aperti e stampa **una volta** un nuovo collegamento. Tutto finisce nel registro (`auth.admin_bootstrapped`, con chi
l'ha eseguito e da quale macchina).

---

## 10. Problemi frequenti

| Problema | Che cosa fare |
|---|---|
| `required variable AGH_DB_OWNER_PASSWORD is missing a value` | manca il `.env`: esegui `node scripts/setup-env.mjs` nella cartella del progetto |
| `Il file … .env esiste già: non lo sovrascrivo` | è voluto. Se è un'installazione nuova e vuoi ricominciare, sposta tu il vecchio `.env` (dentro ci sono le password del database già creato) |
| `port is already allocated` sulla 8480 | cambia `AGH_WEB_PORT` **e** la porta in `AGH_PUBLIC_URL` nel `.env`, poi `docker compose up -d` |
| `Pool overlaps with other one on this address space` | la rete interna dei contenitori (predefinita `10.213.77.0/24`) si scontra con un'altra rete Docker o della tua macchina. Nel `.env` scegli un'altra rete privata libera e un indirizzo dentro di essa per le pagine web, per esempio `AGH_SUBNET=10.213.78.0/24` e `AGH_WEB_IP=10.213.78.10` (evita `172.17`–`172.31` e `192.168.x`, che Docker assegna da solo), poi `docker compose down` e `docker compose up -d`. I dati restano |
| `docker compose logs admin` dice «questa versione ha N migrazioni da applicare» | è un aggiornamento: segui la sezione 7 (copia di sicurezza, poi `docker compose run --rm admin npm run db:migrate`) |
| `aigh-backend` non diventa `healthy` | `docker compose logs backend`: all'avvio il server controlla tutti i parametri di produzione e dice quale non va |
| L'accesso non resta (torni sempre alla pagina di accesso) | i cookie sono «sicuri»: su `http://localhost` funzionano con Chrome, Edge e Firefox. Safari può rifiutarli: usa un altro browser o l'HTTPS (sezione 8) |
| `Credenziali del database non ammesse` | il comando va eseguito con il servizio `admin` (`docker compose run --rm admin …`), non con `backend` |
| Il collegamento d'invito è scaduto o perso | rigeneralo con il comando della sezione 9 |
| Hai cambiato le password nel `.env` dopo il primo avvio | il database tiene quelle vecchie: rimetti le vecchie. Le password del database si leggono solo alla creazione del volume |
| `docker compose up --build` si ferma con `UNABLE_TO_VERIFY_LEAF_SIGNATURE` o `self-signed certificate` | un antivirus o un proxy aziendale intercetta i collegamenti cifrati e Docker non riconosce il suo certificato: sospendi la scansione HTTPS dell'antivirus durante la costruzione, oppure costruisci da una rete senza intercettazione |
| Prova della posta: «il collegamento protetto non è riuscito» da un computer personale | spesso è l'antivirus che intercetta la posta in uscita sulle porte 587 e 465: usa la porta 2525 se il tuo fornitore la offre (con STARTTLS), oppure escludi la posta in uscita dalla scansione. Su un server senza antivirus che intercetta non succede |
| Prova della posta: «il server non ha accettato il nome utente o la password» ma i dati sono giusti | alcuni fornitori (per esempio Brevo) accettano l'accesso solo dagli indirizzi IP autorizzati: aggiungi l'indirizzo del server fra quelli ammessi nel pannello del fornitore. Controlla anche di aver usato la chiave SMTP (non la chiave API) e il login SMTP (non la tua e-mail) |
| Ho cambiato porta o server nella posta in uscita e il salvataggio viene rifiutato | cambiando server, porta o nome utente la password va riscritta: è voluto, così una password salvata non può essere mandata a un altro server. La prova usa sempre le impostazioni salvate: prima salva, poi prova |
| Vuoi solo vedere com'è, senza installare nulla | modalità dimostrativa del solo frontend: [README](../README.md), «Modo più rapido» |

---

## Per chi sviluppa

L'installazione per lo sviluppo (database di sviluppo sulla porta 5433, dati dimostrativi, server con ricarica
automatica) resta quella del [README](../README.md#applicazione-completa-backend--database--frontend). Il primo avvio
funziona anche lì, da `backend/`:

```bash
npm run setup                    # organizzazione vuota e amministratore del sistema (DATABASE_ADMIN_URL dal .env)
npm run setup -- --dimostrativo  # solo sviluppo: AZZERA il database e carica i dati inventati
```

`--dimostrativo` parte solo con `NODE_ENV=development` o `test`, e su un database che contiene dati chiede di scrivere
`AZZERA <nome del database>`. I test del comando: `npm run test:setup` (database proprio, vedi
`backend/test-setup/setup.test.ts`).
