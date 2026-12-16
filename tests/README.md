# Suite black-box di sicurezza — AI Governance Hub

Test di contratto e di sicurezza contro l'API in esecuzione (`docs/contratto-api.md`), scritti senza conoscere l'implementazione. Riferimenti: `docs/sicurezza/02-requisiti-sicurezza.md` (requisiti `SEC-xx`) e `docs/sicurezza/03-strategia-test.md`.

## Prerequisiti

- Node 22 o superiore (sviluppata con Node 24), Docker con il container `agh-postgres` del backend avviato (`npm run db:up` in `backend/`).
- **Non eseguire la suite sul backend di sviluppo (porta 3000)**: l'utente lo usa con l'app e i dati devono restare puliti. Usare l'ambiente dedicato qui sotto. I test distruttivi rifiutano di partire contro la porta 3000.

## Ambiente dedicato (porta 3100, database `agh_sec`)

Seconda istanza del backend, con un database separato creato nello stesso PostgreSQL. Usa solo variabili d'ambiente e i comandi del README del backend (seed = azzeramento + migrazioni + dati demo); il codice del backend non viene toccato. Le variabili impostate dallo script hanno precedenza su `backend/.env` (dotenv non sovrascrive variabili già presenti), che lo script non legge. Log, PID ed evidenze dell'istanza stanno in `tests/.sec-env/`.

```powershell
# dalla radice del progetto
powershell -ExecutionPolicy Bypass -File tests/scripts/sec-env.ps1 reset    # crea agh_sec se manca, seed, avvio su :3100
powershell -ExecutionPolicy Bypass -File tests/scripts/sec-env.ps1 status
powershell -ExecutionPolicy Bypass -File tests/scripts/sec-env.ps1 stop     # ferma SOLO l'istanza avviata dallo script
powershell -ExecutionPolicy Bypass -File tests/scripts/sec-env.ps1 start -RateLimitMax 300   # per il test di rate limiting
powershell -ExecutionPolicy Bypass -File tests/scripts/sec-env.ps1 start -ReferenceDate 2027-02-15   # simula il passare del tempo (scadenze)
```

Esecuzione completa nell'ambiente dedicato (con i test distruttivi):

```powershell
cd tests
$env:AGH_BASE_URL = "http://127.0.0.1:3100/api/v1"
$env:AGH_ALLOW_DESTRUCTIVE = "1"
npm test
```

Ripetere `sec-env.ps1 reset` prima di ogni esecuzione completa: i test distruttivi consumano proposte e attività del seed e creano impieghi. Il test di rate limiting va eseguito a parte con l'istanza avviata con `-RateLimitMax 300` e `AGH_TEST_RATE_LIMIT=1`. I test `AGH_EXPECT_PRODUCTION=1` richiedono un'istanza avviata con `NODE_ENV=production` e `AUTH_MODE` diverso da `demo` (vedi `docs/sicurezza/03-strategia-test.md` §8).

Nota: da uno strumento che attende la fine dei processi figli (alcuni terminali integrati) `sec-env.ps1 start` può non restituire il controllo finché l'istanza è attiva; in quel caso avviarlo in un terminale separato.

## Wizard con il modello: modello finto (fase 11)

I test del Wizard con il modello (`specs/v11-*.test.ts`) usano un modello finto locale che risponde come vuole il test, senza chiamare servizi esterni. L'SDK del backend legge `ANTHROPIC_BASE_URL`: avviando l'istanza con quella variabile, le chiamate arrivano al finto. La chiave è finta: `backend/.env` non viene letto dalla suite e la sua chiave non viene usata, perché le variabili già impostate prevalgono.

```powershell
# dalla radice del progetto
Start-Process node -ArgumentList 'tests/scripts/fake-anthropic.mjs','3199' -WindowStyle Hidden
$env:ANTHROPIC_BASE_URL = 'http://127.0.0.1:3199'; $env:ANTHROPIC_API_KEY = 'sk-ant-fake-sec-test'
powershell -ExecutionPolicy Bypass -File tests/scripts/sec-env.ps1 start
cd tests; $env:AGH_FAKE_MODEL_URL = 'http://127.0.0.1:3199'   # oltre a AGH_BASE_URL e AGH_ALLOW_DESTRUCTIVE
```

Senza `AGH_FAKE_MODEL_URL` quei test vengono saltati. Dopo l'uso bisogna fermare anche il processo del modello finto.

## Esecuzione

```bash
cd tests
npm install
npm test                      # tutta la suite
npx vitest run specs/auth.test.ts   # un solo file
npm run typecheck
```

Su Windows eseguire da PowerShell o cmd: da Git Bash, con il percorso che contiene spazi, vitest può non trovare i file di test ("No test files found").

In PowerShell le variabili si impostano con `$env:AGH_TENANT_A_USER = "<uuid>"` prima di `npm test`.

## Variabili d'ambiente

| Variabile | Obbligatoria | Default | Significato |
|---|---|---|---|
| `AGH_BASE_URL` | no | `http://localhost:3000/api/v1` | URL di base dell'API |
| `AGH_TENANT_A_USER` | no* | primo `caio` di `GET /demo-users` | ID di un utente del tenant A (preferibilmente `caio`) |
| `AGH_TENANT_B_USER` | no* | primo utente di un altro tenant | ID di un utente del tenant B |
| `AGH_A_<RUOLO>_USER` | no | da `GET /demo-users` | Utente del tenant A con quel ruolo, es. `AGH_A_BOARD_USER`, `AGH_A_COMPLIANCE_USER`, `AGH_A_SYSTEM_OWNER_USER` |
| `AGH_SOD_TASK_ID`, `AGH_SOD_USER` | no | ricerca automatica | Task di approvazione in cui l'assegnatario è anche chi ha eseguito la valutazione (test di segregazione) |
| `AGH_GATE_TASK_ID`, `AGH_GATE_USER` | no | ricerca automatica | Task con condizioni non soddisfatte e il suo assegnatario (test del gate) |
| `AGH_SYSTEM_CREATE_BODY` | no | `{"name":…,"description":…,"purpose":…}` | Corpo JSON per `POST /systems` (il contratto non lo specifica); `name` viene sempre sovrascritto con il prefisso di test |
| `AGH_SYSTEM_PATCH_BODY` | no | `{"description":…}` | Corpo di una modifica non rilevante |
| `AGH_SYSTEM_RELEVANT_PATCH_BODY` | no | `{"purpose":…}` | Corpo di una modifica rilevante (apre il workflow e scrive nel registro) |
| `AGH_MAX_UPLOAD_BYTES` | no | `26214400` (25 MB) | Limite di upload atteso; la suite invia limite + 1 byte |
| `AGH_ALLOW_DESTRUCTIVE` | no | off | `1` abilita i test che alterano il seed (fase 2: gate documentali, impieghi, obblighi, presidi, score; fase 1: decisione su un task, archiviazione di una proposta). Rifiutato contro la porta 3000 salvo `AGH_FORCE_DESTRUCTIVE=1` |
| `AGH_EXPECT_PRODUCTION` | no | off | `1` verifica la configurazione non di sviluppo: `/demo-users` → 404 e `X-Demo-User` ignorato. Eseguire solo `specs/auth.test.ts` |
| `AGH_SNAPSHOT_DASHBOARD` | no | off | `1` include lo score di tenant della dashboard nelle fotografie "nulla è cambiato" dei test sulle proposte (usare solo con un DB non condiviso con altri processi) |
| `AGH_TIME_TRAVEL` | no | off | `1` abilita i test sulle sperimentazioni scadute; richiede l'istanza avviata con `sec-env.ps1 start -ReferenceDate 2027-02-15` |
| `AGH_TEST_RATE_LIMIT` | no | off | `1` abilita il test di rate limiting (invia fino a `AGH_RATE_LIMIT_REQUESTS`, default 400, richieste) |
| `AGH_TIMEOUT_MS`, `AGH_REQUEST_TIMEOUT_MS` | no | 240000 / 15000 | Timeout per test e per richiesta (il timeout per test è ampio perché il client attende `Retry-After` sui 429) |

Nota sul rate limiting: la suite invia diverse centinaia di richieste al minuto. Se il backend risponde 429, il client attende `Retry-After` e ripete (fino a 3 volte); l'esecuzione completa può quindi durare qualche minuto con il limite di sviluppo (`RATE_LIMIT_MAX=1000`).

\* Se `GET /demo-users` è disponibile la suite ricava da sola utenti, ruoli e tenant (completando i dati con `GET /me`). Altrimenti servono almeno `AGH_TENANT_A_USER` e `AGH_TENANT_B_USER`, più gli utenti per ruolo.

Esempio:

```bash
AGH_TENANT_A_USER=11111111-1111-4111-8111-111111111111 \
AGH_TENANT_B_USER=22222222-2222-4222-8222-222222222222 \
npm test
```

## Come leggere i risultati

- I titoli marcati **[contratto]** verificano regole scritte in `docs/contratto-api.md`: un fallimento è un difetto.
- I titoli marcati **[SEC-xx]** verificano requisiti di `02-requisiti-sicurezza.md`: un fallimento è un requisito di sicurezza non ancora recepito.
- I test **saltati** indicano nel motivo quale dato di seed o variabile manca (es. nessun task con condizioni non soddisfatte). Un test saltato non è un test superato.
- Se il backend non risponde, la suite si ferma subito con il messaggio `[setup] Backend NON raggiungibile`.

## Proprietà della suite

- **Ripetibile**: ogni esecuzione crea le proprie risorse con un `runId` unico; nessun test dipende da dati creati da esecuzioni precedenti.
- **Indipendente dall'ordine**: verificato con `npx vitest run --sequence.seed=<n>` su più valori; nessun test consuma attività condivise del seed (le proposte del Navigator sono l'unica eccezione: quando sono finite i test vengono saltati e basta `sec-env.ps1 reset`).
- **Ordine casuale**: ogni file prepara i propri dati; vitest esegue i test in ordine casuale (`sequence.shuffle`).
- **Non distruttiva per default**: le richieste che i controlli del server devono rifiutare non cambiano lo stato *se il server è corretto*; un fallimento può invece lasciare dati modificati, ed è esso stesso il difetto da segnalare. Dopo una serie di fallimenti, ripristinare il seed.
- **Solo locale**: nessuna chiamata a sistemi esterni.

## Struttura

```
src/config.ts        variabili d'ambiente, prefisso di test
src/http.ts          client HTTP (fetch), normalizzazione elenchi ed errori
src/fixtures.ts      scoperta di utenti, tenant, sistemi, task, proposte, controlli, evidenze
src/files.ts         file di test (PDF minimo, file ostili, nomi con percorsi)
src/global-setup.ts  verifica preliminare di raggiungibilità; blocca i test distruttivi sulla porta 3000
src/v2.ts            ID fissi del seed e funzioni per i test di fase 2 (score esatto, presidi, upload)
specs/*.test.ts      test per area (vedi 03-strategia-test.md §4)
specs/v10-*.test.ts  fase 10 (contratti 0.6.5, 0.7.0, mvp3-0.1.0): consultazioni del racconto, incidenti e azioni, persone e competenze
src/v10.ts           incidenti portati fino al passo voluto (segnalazione, classificazione, contenimento, analisi), azioni e prove
specs/v9-*.test.ts   fase 9 (contratto 0.6.4): lettura verificabile, rotte dell'auditor
specs/v8-*.test.ts   fase 8 (contratti 0.6.2–0.6.3): presidi, nuovo esame, nota di lettura
specs/v7-*.test.ts   fase 7 (contratto 0.6.1): correzioni del Wizard e presidi
specs/v6-*.test.ts   fase 6 (contratto 0.6.0): Wizard
src/wizard.ts        sessioni del Wizard e compilazione automatica delle schede
specs/v5-*.test.ts   fase 5 (contratto 0.5.0): classificazione alla creazione, sostituzioni, presidi con lavori aperti
specs/v4-*.test.ts   fase 4 (contratto 0.4.0): fatti alla creazione, sperimentazioni scadute
specs/v3-*.test.ts   fase 3 (contratto 0.3.0): dichiarazioni sul profilo, presidi con seconda approvazione, registro dell'organizzazione
specs/v2-*.test.ts   fase 2: gate documentali, impieghi/applicativi, obblighi, presidi, score (seed noto, distruttivi)
scripts/sec-env.ps1  ambiente dedicato (seconda istanza del backend + database agh_sec)
```
