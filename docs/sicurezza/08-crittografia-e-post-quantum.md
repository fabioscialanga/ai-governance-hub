# Crittografia e predisposizione post-quantistica

10 dicembre 2026 · per il proprietario del prodotto, per chi gestisce l'installazione e per chi ne parla in pubblico

> **In breve.** Abbiamo elencato tutti gli usi della crittografia nella piattaforma. Il registro non alterabile ora può
> cambiare algoritmo delle impronte senza invalidare lo storico. L'impronta di testa si può firmare con ML-DSA (FIPS 204,
> post-quantistico), fuori dalla piattaforma. Il canale TLS ibrido X25519MLKEM768 dipende dal proxy e dal database: qui
> ci sono le istruzioni, ma **non è stato provato**. La piattaforma **non** è «a prova di computer quantistico» e non va
> detto.

## 1. Che cosa minaccia davvero un computer quantistico

- **Shor** rompe la crittografia a chiave pubblica di oggi: RSA, Diffie-Hellman e curve ellittiche (ECDHE, ECDSA,
  Ed25519). Il rischio più vicino è **«registra adesso, decifra dopo»**: chi intercetta oggi il traffico TLS cifrato con
  uno scambio di chiavi classico potrebbe leggerlo in futuro.
- **Grover** dimezza, in pratica, la forza di hash e cifrari simmetrici. AES-256 e SHA-256 restano adeguati: le linee
  guida (NIST, BSI, ANSSI) non chiedono di sostituirli, ma di usare chiavi di 256 bit.
- Password, codici e token che si verificano **online** sono protetti dai tetti sui tentativi, non dalla crittografia:
  un computer quantistico non accelera i tentativi contro il server.

## 2. Inventario (stato al 10 dicembre 2026, migrazione 0044)

| # | Dove | Che cosa | Algoritmo e misura | Rischio quantistico | Che cosa fare |
|---|------|----------|--------------------|---------------------|---------------|
| 1 | `backend/src/auth/crypto.ts` `hashPassword` | Password degli utenti | Argon2id (`crypto.argon2` di Node), m=19456 KiB, t=2, p=1, sale 16 byte, risultato 32 byte; limiti in `PROD_LIMITS.argon2` | Basso: Grover non aiuta molto contro una funzione lenta e con molta memoria | Niente. Si possono alzare i parametri con `AUTH_ARGON2_*` |
| 2 | `auth/crypto.ts` `randomToken` | Token di sessione, sfida del secondo fattore, inviti, reimpostazione della password, password iniziale di `create-admin` | 32 byte casuali (256 bit) | Nessuno pratico (Grover: 128 bit effettivi, e solo offline) | Fatto: provato dal test `chain-agility` |
| 3 | `auth/crypto.ts` `tokenHash` | Token salvati nel DB solo come impronta | SHA-256 | Basso: l'impronta di un valore a 256 bit resta irrecuperabile | Niente |
| 4 | `auth/crypto.ts` `safeEqual` | Confronti di token e impronte | SHA-256 di entrambi i lati, poi `timingSafeEqual` (tempo costante) | Non pertinente | Fatto: provato |
| 5 | `auth/crypto.ts` `csrfFor` | Token anti-CSRF | HMAC-SHA256 del token di sessione, 256 bit | Basso | Niente |
| 6 | `auth/crypto.ts` `encryptSecret` | Segreti TOTP cifrati nel DB | AES-256-GCM, IV di 12 byte, AAD = id dell'utente | Basso (AES-256) | Niente |
| 7 | `auth/crypto.ts` `resolveMfaKey` | Chiave dei segreti | `AUTH_MFA_ENCRYPTION_KEY` (32 byte). Solo in sviluppo e nei test: `backend/.auth-dev-key`, 32 byte casuali, permessi ristretti al solo utente; file non aperto in questo lavoro | Basso | In produzione è obbligatoria e va custodita fuori dal deposito |
| 8 | `auth/crypto.ts` `recoveryCodeHash`, `deviceKey`; `auth/security-events.ts` | Sottochiavi per codici di recupero, cookie di dispositivo, pseudonimo dei soggetti degli eventi di sicurezza | HKDF-SHA256 → 32 byte; poi HMAC-SHA256 | Basso | Niente |
| 9 | `auth/totp.ts` | Secondo fattore (app di autenticazione) | RFC 6238: segreto di 160 bit, HMAC-SHA1, 6 cifre, confronto a tempo costante | Basso: il codice vale 30 secondi e i tentativi sono limitati | **Eccezione motivata:** resta SHA-1 a 160 bit perché è ciò che le app di autenticazione accettano in modo affidabile |
| 10 | Codici di recupero | Da digitare a mano | Circa 40 bit, salvati come HMAC con chiave segreta, tentativi limitati | Si verificano online: il quantistico non aiuta | **Eccezione motivata:** sono fatti per essere digitati. Senza la chiave del server non si possono provare offline |
| 11 | Cookie di dispositivo | Riconoscimento del dispositivo (OWASP) | Nonce di 128 bit (non segreto) e MAC HMAC-SHA256 a 256 bit | Basso | Niente |
| 12 | `domain/shadow-service.ts` | Codice di seguito delle segnalazioni anonime («Usi non autorizzati») | 26 caratteri da 32 simboli = 130 bit, salvato come SHA-256; quote in memoria con HMAC e sale casuale del processo | Si verifica online con quote: il quantistico non aiuta | Sotto i 256 bit. Codice di un altro lavoro, in corso: **non modificato**. Vedi il § 6 |
| 13 | `audit/chain.ts`, migrazioni 0031 e 0044 | Catena delle impronte di `audit_events` e `security_events`; àncore dei segmenti | Predefinito SHA-256. Dalla 0044 algoritmo **per voce**: sha256, sha384, sha512, sha3-256 o sha3-512 (`AUDIT_CHAIN_HASH`) | Basso: SHA-256 resta adeguato. L'agilità serve a cambiare senza riscrivere | Fatto (§ 3) |
| 14 | `audit/head-signature.ts` | Firma dell'impronta di testa | **ML-DSA-65** (FIPS 204) predefinito; ammessi anche 44 e 87. Facoltativa, fuori dalla piattaforma | Post-quantistico | Fatto (§ 4) |
| 15 | `storage/storage.ts`, `mvp3/common/{imports,collections,indicators}.ts`, `mvp3/migrate.ts`, `wizard/bank.ts`, `wizard/service.ts`, `domain/board-report.ts` | Impronte di file caricati, import, versioni della banca, istantanee del report per il vertice | SHA-256 | Basso | Niente |
| 16 | `email/transport.ts` | Invio delle e-mail | TLS verso il server SMTP (implicito o STARTTLS), almeno TLS 1.2, certificato verificato; `randomBytes(6)` solo per i nomi dei file di prova | Lo scambio di chiavi dipende dal server SMTP (classico) | Fuori dal codice: dipende dal fornitore della posta |
| 17 | Connessione al database | Credenziali e dati in transito | TLS di `pg` con `sslmode`; in produzione `dbUrlProblems` impone `require`, `verify-ca` o `verify-full` | Scambio di chiavi classico: rischio «registra adesso, decifra dopo» | Ibrido X25519MLKEM768 (§ 5), **non provato** |
| 18 | Proxy inverso (nginx, IIS, bilanciatore) | HTTPS verso i browser; HSTS quando `AUTH_COOKIE_SECURE` | Dipende dal proxy | Come sopra | Ibrido X25519MLKEM768 (§ 5), **non provato** |
| 19 | `gen_random_uuid()`, `randomUUID()` | Identificativi | UUID v4 (122 bit) | Non sono segreti | Niente |
| 20 | Crittografia asimmetrica nel codice | — | Nessuna, a parte la firma ML-DSA facoltativa (#14). Le chiavi pubbliche classiche stanno solo nel TLS esterno (#16–#18) | — | — |

## 3. Registro non alterabile: algoritmo sostituibile (migrazione 0044)

- **Che cosa cambia.**
  - Ogni voce di `audit_events` e `security_events` ha la colonna `hash_alg` (vincolo sull'elenco ammesso).
  - Il trigger della catena calcola `hash = H(prev_hash | riga canonica)` con l'algoritmo che il server passa alla
    sessione (`app.chain_hash`, da `AUDIT_CHAIN_HASH`). Il predefinito resta `sha256`, quindi il comportamento è identico
    a prima.
  - I due `sha3` usano `pgcrypto`, che la 0044 prova a installare. Se l'installazione non riesce, scegliere un sha3 fa
    fallire la scrittura, e non in silenzio.
  - Le àncore dei segmenti accettano impronte di 64, 96 o 128 cifre.
- **Catene miste.** La verifica (`npm run audit:verify`, la verifica quotidiana e `agh_chain_range_ok`) ricalcola ogni
  voce con il **suo** algoritmo. Le voci vecchie non si ricalcolano e non si riscrivono. L'uscita dice, per ogni catena,
  quante voci ci sono per algoritmo. `GET /api/v1/audit-chain` riporta `headAlg`, `newEntriesAlg` e `algorithmNote`.
- **Manomissione.** Cambiare `hash_alg` di una voce rompe la catena in quel punto, perché l'impronta non torna più. La
  modifica è comunque vietata dai trigger di sola aggiunta.
- **La migrazione non converte dati.** Le righe esistenti ricevono `hash_alg = 'sha256'` come valore predefinito,
  senza ricalcolo.
  - È stato provato su un database temporaneo con una catena popolata: 25 voci del registro e 3 eventi di sicurezza.
    Dopo la 0044 le righe sono identiche, la catena risulta integra con `{sha256: 25}`, `agh_chain_range_ok` dà vero e
    rieseguire la migrazione non cambia nulla.
  - I trigger esistenti (sola aggiunta, aggregazione degli eventi di sicurezza, chiusura dei segmenti) sono stati
    ridefiniti solo nel calcolo dell'impronta.
- **Limite.** Le connessioni che non impostano `app.chain_hash` (seed, `psql`) scrivono `sha256`. Per una copertura
  uniforme si usa `ALTER DATABASE … SET app.chain_hash = '…'`.

## 4. Firma ML-DSA dell'impronta di testa

- **Verifica fatta davvero** in questo ambiente il 10 dicembre 2026: Node v24.15.0 con OpenSSL 3.5.5.
  `generateKeyPairSync('ml-dsa-65')` funziona; la firma è di 3309 byte, la verifica dà vero e la chiave pubblica SPKI è
  di 1974 byte. Il programma controlla il supporto a ogni uso: con un Node senza ML-DSA dice che la firma non è
  disponibile, senza inventarla.
- **Comandi** (dettagli in `backend/README.md`):
  - `npm run audit:keygen -- --private <file> --public <file> [--alg ml-dsa-44|ml-dsa-65|ml-dsa-87]`;
  - `npm run audit:head -- --tenant <uuid> --out <file> --sign`, con la chiave in `AUDIT_HEAD_SIGNING_KEY`;
  - `npm run audit:verify -- --signature <file> [--public-key <file>]`, con la chiave pubblica in
    `AUDIT_HEAD_PUBLIC_KEY`.
- **Regole.**
  - I file delle chiavi non possono stare dentro il progetto: il programma li rifiuta. Non si sovrascrivono e hanno
    permessi ristretti.
  - La chiave privata non va mai sul server, nel database o nel deposito.
  - Senza chiave la firma è spenta e il comando lo dice.
  - Sono accettate solo chiavi ML-DSA: una chiave Ed25519, per esempio, è rifiutata.
- **Che cosa prova la verifica.** La firma è valida per quella chiave; la catena attuale è integra fino alla riga
  firmata; quella riga ha ancora la stessa impronta.
- **Che cosa non fa.** Non sostituisce la marca temporale qualificata né la conservazione del documento fuori dal
  sistema. Non impedisce a chi controlla il database di riscrivere la catena: lo **rende scopribile** confrontandola con
  la testa firmata.
- **Ventesima riprova di sicurezza (11 dicembre 2026). Tre punti visti nella lettura del codice e non ancora provati dall'esterno** (`06-verifica-owasp.md` §0.7):
  - una testa firmata vecchia, ripresentata, risulta ancora valida, perché la verifica non controlla la freschezza. Va confrontata con la testa più recente conservata fuori;
  - il controllo «chiave fuori dal progetto» confronta i percorsi senza risolvere i collegamenti simbolici (`realpath`);
  - `app.chain_hash` è un'impostazione di sessione che anche `agh_app` può cambiare. Gli algoritmi ammessi restano forti, quindi non si può scendere a un algoritmo debole.

  L'inventario della tabella resta corretto. Sono limiti d'uso, non errori.
- **Ventunesima riprova (12 dicembre 2026), provato dall'esterno:** come `agh_app`, `app.chain_hash = 'md5'` si imposta, ma la scrittura nella catena la rifiuta (`agh_chain_alg_now` ammette solo sha256, sha384, sha512, sha3-256 e sha3-512). Il primo punto qui sopra resta non provato: firma vecchia con `--max-age-days`.

## 5. TLS ibrido X25519MLKEM768 (fuori dal codice, NON provato)

Lo scambio di chiavi ibrido X25519MLKEM768 unisce la curva classica X25519 e ML-KEM-768 (FIPS 203): la sessione resta
sicura finché regge almeno uno dei due. Si configura sui componenti che terminano il TLS, non nel codice
dell'applicazione. **Nessuna di queste configurazioni è stata provata in questo lavoro.**

- **Proxy inverso (nginx).**
  - Serve nginx compilato con OpenSSL 3.5 o successivo:
    `ssl_protocols TLSv1.3 TLSv1.2; ssl_ecdh_curve X25519MLKEM768:X25519:prime256v1;`.
  - Si controlla con un client recente, per esempio `openssl s_client -connect host:443 -groups X25519MLKEM768`, oppure
    dagli strumenti per sviluppatori del browser: il gruppo scambiato è X25519MLKEM768.
  - I browser recenti lo propongono già. Se il client non lo supporta, la connessione ripiega su X25519, che resta
    classico.
- **IIS, bilanciatori, CDN.** Dipende dalla versione e dal fornitore: va chiesto e verificato caso per caso.
- **PostgreSQL.**
  - Il server deve usare OpenSSL 3.5 o successivo. In PostgreSQL 18 c'è il parametro `ssl_groups`
    (`ssl_groups = 'X25519MLKEM768:X25519'`); nelle versioni precedenti c'è `ssl_ecdh_curve`, che accetta un solo
    gruppo e potrebbe non bastare.
  - Il client è il driver `pg` di Node, che usa l'OpenSSL di Node (3.5.5 qui). Lo scambio ibrido si ottiene solo se
    lo offrono entrambi i lati: va verificato sul server reale, per esempio leggendo il gruppo negoziato dai log o
    con `openssl s_client -starttls postgres -groups X25519MLKEM768`.
  - Il Docker di sviluppo (PostgreSQL 16.14) **non** lo fa.
- **Posta (SMTP).** Dipende dal fornitore.

## 6. Decisioni aperte per il proprietario

1. **Codice di seguito delle segnalazioni anonime (130 bit).** Va bene contro i tentativi online, che sono limitati; è
   sotto la soglia di 256 bit chiesta per i segreti casuali. Si può portare a 52 caratteri (260 bit) per i codici nuovi
   mantenendo validi quelli vecchi, perché la ricerca avviene per impronta. Il codice è di un altro lavoro in corso e
   non è stato modificato.
2. **Algoritmo predefinito della catena.** Resta `sha256`, che oggi è adeguato. Passare a `sha512` o `sha3-512` è una
   scelta di prudenza a lungo termine: le impronte diventano più lunghe (128 cifre) e costano poco di più.
3. **Firma della testa.** Decidere chi custodisce la chiave privata e ogni quanto si firma. Suggerimento: dopo ogni
   chiusura mensile, conservando il file firmato fuori dal sistema.

## 7. Che cosa si può dire in pubblico e che cosa no

**Si può dire (vero e verificato):**

> «La piattaforma è predisposta per la crittografia post-quantistica: l'algoritmo delle impronte del registro non
> alterabile è sostituibile senza invalidare lo storico, e l'impronta di testa del registro può essere firmata con
> ML-DSA (FIPS 204), lo standard post-quantistico del NIST. I segreti usano chiavi e token di 256 bit. Non affermiamo
> che sia a prova di computer quantistico.»

**Si può dire con una condizione:**

- «Il traffico può usare lo scambio di chiavi ibrido X25519MLKEM768» **solo** se l'installazione specifica l'ha
  configurato e verificato sul proxy e sul database (§ 5). Oggi non è provato.

**Non si deve dire:**

- «A prova di computer quantistico», «quantum-proof», «quantum-safe» o «resistente ai computer quantistici» detti della
  piattaforma intera: il TLS di oggi dipende dall'installazione, e il secondo fattore (HMAC-SHA1) è una scelta di
  compatibilità.
- «Il registro è firmato con crittografia post-quantistica», senza dire che la firma è facoltativa, si fa fuori dalla
  piattaforma e riguarda solo l'impronta di testa.
- «Certificato» o «conforme» a FIPS 203 o 204: si usano gli algoritmi di OpenSSL, ma non c'è nessuna validazione FIPS
  del modulo.
