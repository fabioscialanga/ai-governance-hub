# 02 — Requisiti di sicurezza

Versione 0.1 — 30 novembre 2026
Destinatari: sviluppatori backend e frontend. Ogni requisito ha un codice `SEC-xx` (richiamato in `01-threat-model.md`), un livello e il modo di verificarlo.

**Livelli**
- **MVP 1** — obbligatorio per chiudere il vertical slice. Un requisito MVP 1 non soddisfatto è un difetto bloccante.
- **PROD** — obbligatorio prima di qualunque uso fuori dallo sviluppo locale (demo esterne, staging condiviso, pilot con dati reali, produzione).

**Modi di verifica**
- `SUITE` — coperto dalla suite black-box in `tests/` (il nome del file è indicato).
- `TEST-INT` — test di integrazione nel backend (con DB reale), da scrivere a cura dello sviluppatore.
- `REVIEW` — revisione del codice o della configurazione (checklist in fase 2).
- `CI` — controllo automatico in pipeline.

---

## A. Isolamento tra tenant

| Codice | Requisito | Livello | Verifica |
|---|---|---|---|
| SEC-01 | Ogni tabella con dati di un tenant ha `tenant_id NOT NULL`. Ogni query di lettura e scrittura passa da uno strato di accesso ai dati che aggiunge il filtro `tenant_id = <tenant della sessione>`; nessun handler costruisce query senza questo strato. | MVP 1 | REVIEW (grep di accessi diretti a `db.select/update/delete` fuori dai repository); SUITE `tenant-isolation.test.ts` |
| SEC-02 | Una risorsa di un altro tenant risponde **404** con lo stesso `error.code` e lo stesso messaggio di una risorsa inesistente, per GET e per ogni POST/PATCH su `:id`, anche quando il corpo è invalido (nessuna differenza 400/404 rivelatrice). | MVP 1 | SUITE `tenant-isolation.test.ts` |
| SEC-03 | Row-Level Security PostgreSQL attiva sulle tabelle tenant (`SET app.tenant_id` per transazione), come seconda linea di difesa. | PROD | TEST-INT: una query senza filtro esplicito non restituisce righe di altri tenant |
| SEC-04 | Elenchi, filtri (`ownerId`, `systemId`, `q`) e aggregati (dashboard, score, contatori) considerano solo il tenant corrente; un filtro che punta a un ID di altro tenant dà elenco vuoto. | MVP 1 | SUITE `tenant-isolation.test.ts` |
| SEC-05 | Ogni ID ricevuto nel corpo o in query (`controlId`, `ownerId`, `evidenceId`, `systemId`) viene risolto nel tenant corrente prima dell'uso; un ID di altro tenant produce 400 `VALIDATION_ERROR` o 404, mai un collegamento. | MVP 1 | SUITE `input-validation.test.ts`, `evidence-upload.test.ts` |
| SEC-06 | Il tenant deriva esclusivamente dall'identità autenticata. `tenantId` in corpo, query o header (`X-Tenant-Id`, `X-Forwarded-*`) non ha alcun effetto. | MVP 1 | SUITE `auth.test.ts` |

## B. Autenticazione

| Codice | Requisito | Livello | Verifica |
|---|---|---|---|
| SEC-07 | Ogni endpoint sotto `/api/v1` (eccetto `GET /demo-users` in sviluppo) senza `X-Demo-User` valido risponde 401 con il formato errori del contratto (`code: "UNAUTHENTICATED"` suggerito). Valori non UUID, UUID sconosciuti, vuoti, utenti disattivati → 401. Nessun utente di fallback. | MVP 1 | SUITE `auth.test.ts` |
| SEC-08 | Modalità demo attiva solo con `AUTH_MODE=demo` **e** `NODE_ENV=development`; altrimenti il plugin non è registrato, `GET /demo-users` risponde 404 e `X-Demo-User` è ignorato (401). Il server rifiuta di avviarsi con `AUTH_MODE=demo` e `NODE_ENV=production`. Vedi `01-threat-model.md` §6. | MVP 1 (il flag), PROD (verifica in ambiente) | REVIEW; SUITE `auth.test.ts` con `AGH_EXPECT_PRODUCTION=1` |
| SEC-09 | Gli eventi di registro riportano il metodo di autenticazione (`demo`/`sso`). I dati creati in modalità demo non sono migrati in produzione. | PROD | REVIEW |
| SEC-12 | SSO OIDC (Entra ID) con MFA imposta dall'IdP; validazione di firma, `iss`, `aud`, `exp`; sessioni con scadenza e revoca; mappatura utente → tenant sul server. | PROD (MVP 2) | TEST-INT; REVIEW |
| SEC-13 | Con sessioni basate su cookie: `HttpOnly; Secure; SameSite=Lax` o più restrittivo, protezione CSRF sulle richieste non GET. CORS con allow-list esplicita di origini, mai `*` con credenziali né eco dell'`Origin`. | MVP 1 (CORS), PROD (cookie/CSRF) | SUITE `http-hardening.test.ts` (CORS); REVIEW |

## C. Autorizzazione e segregazione dei compiti

| Codice | Requisito | Livello | Verifica |
|---|---|---|---|
| SEC-14 | Matrice ruolo × azione centralizzata, default-deny, applicata lato server a ogni endpoint di scrittura. Matrice minima proposta (da confermare dall'analista, vedi tabella sotto). `allowedActions` è calcolato lato server e ri-verificato all'esecuzione. | MVP 1 | SUITE `authorization.test.ts`; REVIEW |
| SEC-15 | Segregazione: chi ha eseguito la valutazione non decide il task che la approva; chi ha caricato un'evidenza (qualunque versione) non la revisiona. L'autore è un dato persistito sul server. Risposta 403 `SEGREGATION_OF_DUTIES`; il tentativo respinto è registrato. | MVP 1 | SUITE `segregation.test.ts` |
| SEC-16 | Gate e segregazione valgono per tutte le azioni che fanno avanzare un workflow o hanno effetto di approvazione (`approve`, `approve_with_conditions`, `restrict_scope`), non solo per `approve`. `approve_with_conditions` richiede condizioni esplicite non vuote. | MVP 1 | SUITE `gates-decisions.test.ts`; REVIEW |
| SEC-17 | Lo stato delle condizioni del gate è calcolato solo dal server: un `conditions[]` inviato dal client non può marcare condizioni come soddisfatte. Verifica del gate e transizione nella stessa transazione, con lock o versione ottimistica; doppia decisione concorrente → una sola riesce (l'altra 409). | MVP 1 | SUITE `gates-decisions.test.ts`; TEST-INT per la concorrenza |
| SEC-18 | `rationale` obbligatoria per ogni decisione, revisione di evidenza e risoluzione di proposta: stringa dopo trim di almeno 10 caratteri e al massimo 5.000. Altrimenti 400 `VALIDATION_ERROR`. | MVP 1 | SUITE `gates-decisions.test.ts`, `input-validation.test.ts` |

Matrice minima proposta (✔ consentito, — negato; lettura consentita a tutti i ruoli del tenant salvo diversa indicazione):

| Azione | caio | system_owner | compliance | security | procurement | auditor | hr | board |
|---|---|---|---|---|---|---|---|---|
| `POST /systems` | ✔ | ✔ | ✔ | — | — | — | — | — |
| `PATCH /systems/:id` | ✔ | ✔ (proprio sistema) | ✔ | — | — | — | — | — |
| `POST /systems/:id/evidence` | ✔ | ✔ | ✔ | ✔ | ✔ | — | — | — |
| `POST /evidence/:id/review` | ✔ | — | ✔ | ✔ | — | — | — | — |
| `POST /tasks/:id/decision` | solo l'assegnatario del task, nel rispetto di SEC-15 | | | | | | | |
| `POST /proposals/:id/resolve` | ✔ | ✔ | ✔ | — | — | — | — | — |

L'auditor non modifica ciò che verifica (manuale cap. I e V). La suite verifica solo i dinieghi più evidenti (`board`, `auditor` su sistemi ed evidenze).

## D. Validazione degli input e superficie HTTP

| Codice | Requisito | Livello | Verifica |
|---|---|---|---|
| SEC-20 | Schemi JSON Fastify per corpo, query e parametri di ogni rotta: tipi stretti, `additionalProperties: false` (campi extra → 400, non ignorati in silenzio), `format: uuid` per gli ID (ID malformato → 400 o 404, mai 500), enum per `action`, `outcome`, `filter`, `risk`, `status`. Solo query parametrizzate. | MVP 1 | SUITE `input-validation.test.ts` |
| SEC-21 | Limiti: `bodyLimit` JSON 1 MB; stringhe brevi (nome, titolo) ≤ 200 caratteri, testi ≤ 5.000; `limit` di paginazione con massimo 100 (valori superiori → 400 o troncati). Superamento → 400/413, mai 500. | MVP 1 | SUITE `input-validation.test.ts` |
| SEC-10 | Handler errori centralizzato: sempre il formato del contratto; nessuno stack trace, SQL, percorso o nome di libreria nella risposta; le risposte 5xx hanno messaggio generico e un `requestId` correlabile ai log. | MVP 1 | SUITE `http-hardening.test.ts`; REVIEW |
| SEC-11 | Header HTTP sulle risposte API: `Content-Type: application/json; charset=utf-8`, `X-Content-Type-Options: nosniff`, `Cache-Control: no-store`, nessun `X-Powered-By`/`Server` con versione. Sul frontend servito in PROD: `Content-Security-Policy` senza `unsafe-inline` per gli script, `Strict-Transport-Security`, `Referrer-Policy: strict-origin-when-cross-origin`, `frame-ancestors 'none'`, `Permissions-Policy`. (`@fastify/helmet`) | MVP 1 (API), PROD (frontend, HSTS) | SUITE `http-hardening.test.ts`; REVIEW |
| SEC-19 | Rate limiting (`@fastify/rate-limit`) per utente e per IP: indicativamente 300 richieste/minuto in lettura, 60/minuto in scrittura, 10/minuto per upload; 429 con `Retry-After`. Quote per tenant sulle funzioni AI. | PROD (configurazione presente ma permissiva in MVP 1) | SUITE `http-hardening.test.ts` con `AGH_TEST_RATE_LIMIT=1` |
| SEC-59 | Il frontend non usa `dangerouslySetInnerHTML` né rendering di HTML/Markdown non sanificato; gli export CSV/XLSX neutralizzano le celle che iniziano con `=`, `+`, `-`, `@`. | MVP 1 (frontend), PROD (export) | REVIEW; test unitari frontend |

## E. Upload delle evidenze

| Codice | Requisito | Livello | Verifica |
|---|---|---|---|
| SEC-22 | Upload: un solo file per richiesta; dimensione massima configurabile (proposta 25 MB) applicata in streaming → 413; allow-list di tipi (PDF, DOCX, XLSX, PNG, JPEG, TXT, CSV) verificata sui magic bytes e non solo sul `Content-Type` → 415 o 400; HTML, SVG, eseguibili e archivi rifiutati. Il nome di archiviazione è generato dal server; il nome originale viene ridotto a basename, privato di separatori, `..`, caratteri di controllo e byte nulli, troncato a 200 caratteri. `controlId` e `title` obbligatori; `controlId` deve appartenere al sistema e al tenant. | MVP 1 | SUITE `evidence-upload.test.ts` |
| SEC-23 | Scansione antimalware prima che l'evidenza sia scaricabile o inviata al Navigator; parsing dei documenti in worker isolato con limiti di tempo e memoria; quote di spazio per tenant. | PROD | TEST-INT; REVIEW |
| SEC-24 | SHA-256 calcolato dal server sui byte effettivamente archiviati; versioni immutabili (una nuova versione è un nuovo oggetto); approvazione legata a id + hash. Storage oggetti non pubblico, chiavi con prefisso tenant, download solo tramite API autorizzata o URL firmato ≤ 5 minuti, sempre `Content-Disposition: attachment` e `nosniff`. | MVP 1 (hash, versioni), PROD (storage e download) | SUITE `evidence-upload.test.ts` (hash); REVIEW |

## F. Registro append-only

| Codice | Requisito | Livello | Verifica |
|---|---|---|---|
| SEC-25 | Ogni transizione di workflow, decisione, revisione di evidenza, risoluzione di proposta, creazione e modifica rilevante di un sistema scrive un evento nella **stessa transazione** della modifica: attore (dall'identità), ruolo, tenant, timestamp del DB, tipo, oggetto, motivazione, valori prima/dopo. Se la scrittura dell'evento fallisce, la modifica fallisce. | MVP 1 | SUITE `audit-trail.test.ts`; REVIEW |
| SEC-26 | Nessuna rotta che modifica o cancella eventi (`PUT/PATCH/DELETE` → 404/405). L'utente DB dell'applicazione ha solo `INSERT, SELECT` sulla tabella eventi; un trigger rifiuta `UPDATE`/`DELETE`/`TRUNCATE`. | MVP 1 (rotte, trigger), PROD (permessi DB separati) | SUITE `audit-trail.test.ts`; TEST-INT (UPDATE fallisce) |
| SEC-27 | Catena di hash per tenant (`hash = SHA-256(prev_hash ‖ evento canonico)`) con verifica periodica; esportazione giornaliera su storage WORM. | PROD | TEST-INT; procedura operativa |
| SEC-28 | Le regole di calcolo di score/KPI sono versionate; ogni modifica di perimetro, soglia o denominatore è un evento di registro (anti-"governare il numero"). | MVP 1 (versione esposta), PROD (eventi) | SUITE (`rulesVersion` presente); REVIEW |

## G. Segreti, cifratura, logging, retention, dipendenze

| Codice | Requisito | Livello | Verifica |
|---|---|---|---|
| SEC-31 | Segreti (credenziali DB, chiavi LLM, client secret SSO, chiavi di cifratura) solo da variabili d'ambiente o secret manager (Azure Key Vault o equivalente in PROD). `.env` in `.gitignore`; un `.env.example` senza valori reali. Nessun segreto nel bundle frontend (solo variabili `VITE_` non sensibili). Rotazione documentata. | MVP 1 (niente segreti nel codice), PROD (secret manager, rotazione) | CI: scansione segreti locale (es. `gitleaks` in locale) ; REVIEW del bundle (`grep` di chiavi nel `dist/`) |
| SEC-32 | Logging strutturato (pino) con `requestId`, `userId`, `tenantId`, rotta, esito, latenza. **Non** si loggano: corpi delle richieste, contenuti dei file, motivazioni integrali, header `Authorization`/`Cookie`/`X-Demo-User` in chiaro (redaction pino), dati personali oltre l'ID utente. Prompt e risposte LLM non si loggano in chiaro. | MVP 1 | REVIEW della configurazione `redact`; ispezione log durante la suite |
| SEC-33 | Cifratura in transito: TLS 1.2+ ovunque fuori dal localhost, incluso il collegamento al DB (`sslmode=verify-full`). Cifratura a riposo: disco/volume del DB, object storage e backup cifrati con chiavi gestite (KMS); valutare cifratura a livello di campo per dati speciali (DPIA, incidenti con dati personali). | PROD | REVIEW dell'infrastruttura |
| SEC-34 | Log di accesso agli oggetti sensibili (download evidenze, export, consultazione audit trail) conservati separatamente; allarmi su: picchi di 404 su ID (scansione IDOR), 401 ripetuti, 403 `SEGREGATION_OF_DUTIES`, upload rifiutati. | PROD | REVIEW; prova con la suite e verifica allarmi |
| SEC-35 | Dipendenze: `package-lock.json` committato, installazioni con `npm ci`; `npm audit --audit-level=high` senza risultati in CI; nessuna dipendenza nuova senza revisione (manutenzione, licenza, download); aggiornamento mensile; SBOM (CycloneDX) per le release. | MVP 1 (lockfile, audit), PROD (SBOM, policy) | CI |
| SEC-36 | Retention configurabile per tipologia documentale e base giuridica (spec. §12): ogni evidenza ha una classe di retention; job di scadenza che cancella o anonimizza file e metadati scaduti lasciando nel registro solo hash e riferimento; legal hold. Backup con retention coerente. | PROD | TEST-INT; REVIEW |
| SEC-37 | Container e runtime: immagine minimale, utente non root, filesystem in sola lettura dove possibile, nessun servizio di debug esposto; PostgreSQL non esposto pubblicamente. | PROD | REVIEW del Dockerfile/compose |
| SEC-38 | Backup verificati con ripristino di prova (spec. §13: 99,5% e backup verificati); il ripristino non deve violare l'append-only (gli eventi ripristinati sono verificabili con la catena di hash). | PROD | Procedura e prova documentata |

## H. Strato AI (Navigator) — prima dell'attivazione di qualunque modello

| Codice | Requisito | Livello | Verifica |
|---|---|---|---|
| SEC-50 | Il modello non ha strumenti con effetti di scrittura sui dati di governance; può solo creare proposte in stato `draft`. | MVP 1 (proposte come record), PROD | REVIEW; SUITE `navigator-proposals.test.ts` |
| SEC-51 | Il contenuto dei documenti è passato al modello delimitato e dichiarato come dato non fidato; le istruzioni di sistema non sono sovrascrivibili dal contenuto; i documenti sono analizzati in ingestion per pattern di injection e segnalati in UI. | PROD | Test con corpus di documenti ostili (vedi `03-strategia-test.md` §6) |
| SEC-52 | Prima dell'invio a un provider: minimizzazione (solo gli estratti necessari), redazione di dati personali identificativi dove la finalità lo consente; provider ammessi per tenant con regione, DPA, opt-out dal training/ZDR documentati; un tenant può vietare i provider esterni. | PROD | REVIEW; test unitari della redazione |
| SEC-53 | Ogni proposta e ogni risposta riporta fonti (documento, versione, posizione), data, modello e versione (spec. §13 Auditabilità); il server verifica che le fonti esistano nel tenant. | MVP 1 (fonti nei record di esempio), PROD (verifica automatica) | SUITE `navigator-proposals.test.ts` (fonti non vuote) |
| SEC-54 | Registro delle chiamate LLM: tenant, utente, finalità, modello/versione, numero di token, esito — senza contenuto in chiaro. | PROD | REVIEW |
| SEC-55 | Una proposta non modifica dati di governance finché non è accettata (contratto, regola 3). L'accettazione richiede motivazione, registra utente, data, fonti, modello/versione, e non vale come approvazione di gate: le modifiche che ne derivano passano per il workflow ordinario con la sua segregazione. | MVP 1 | SUITE `navigator-proposals.test.ts` |
| SEC-56 | In UI le proposte AI sono distinte visivamente e testualmente dalle decisioni ("Proposta del Navigator — non è una decisione"); nessuna accettazione con un clic senza motivazione. | MVP 1 | REVIEW frontend; test e2e |
| SEC-57 | Retrieval isolato per tenant: filtro tenant applicato **dentro** la query vettoriale (o collezione per tenant), nessuna cache semantica o storico di conversazione condiviso tra tenant. Test con stringhe "canarino" uniche per tenant. | PROD (prima del RAG) | TEST-INT con canarini |
| SEC-58 | L'output del modello è reso come testo: niente HTML, link esterni neutralizzati, nessuna immagine remota caricata automaticamente. | PROD | REVIEW frontend; test con output ostile |
| SEC-40 | Vector DB e object storage partizionati per tenant (namespace/prefisso), accesso solo dal backend. | PROD | REVIEW |
| SEC-41 | Job asincroni (ingestion, AI, report) portano `tenantId` esplicito e lo verificano prima di ogni accesso ai dati; nessuna cache di risposta HTTP condivisa (`Cache-Control: no-store`). | PROD | REVIEW; TEST-INT |

## I. Definizione di "fatto" per la sicurezza in MVP 1

Il vertical slice è chiudibile quando: tutti i requisiti MVP 1 sono soddisfatti; la suite `tests/` passa contro il backend con il seed di sviluppo (i test saltati per mancanza di dati di seed sono giustificati nel report); la revisione del codice della fase 2 non trova violazioni di SEC-01, SEC-14, SEC-15, SEC-17, SEC-25, SEC-31, SEC-32.

## L. Requisiti aggiunti in fase 2 (1 dicembre 2026)

| Codice | Requisito | Livello | Verifica |
|---|---|---|---|
| SEC-60 | Una sperimentazione (`pilot`) dura al massimo 180 giorni **dalla data di avvio**. Le proroghe richiedono l'approvazione di Compliance o del CAIO e sono registrate. Alla scadenza l'impiego passa in uno stato che richiede una decisione (onboarding o ritiro). | MVP 1 | REVIEW; SUITE `v2-registry.test.ts` (proroga registrata) |
| SEC-61 | Le modifiche che **riducono** gli obblighi di un impiego non in bozza (fatti del profilo, `personalData`, `specialCategories`, `aiActRoles`, categoria) richiedono la verifica di una persona diversa da chi le dichiara. Finché la verifica manca vale l'esito più prudente: gli obblighi restano, oppure diventano "da determinare". Una dichiarazione che riduce obblighi genera un'attività per Compliance. | MVP 1 | SUITE `v2-obligations.test.ts` |
| SEC-62 | Disattivare un presidio di governo (`change_management` e gli altri con workflow) non deve lasciare senza verifica le modifiche avvenute nel frattempo: o la disattivazione richiede una seconda approvazione, o le modifiche rilevanti a presidio spento generano comunque un'attività. Disattivare un presidio non migliora lo score. | MVP 1 | SUITE `v2-modules.test.ts` |
| SEC-63 | Lo score non migliora per azioni di un singolo utente senza potere di approvazione: creazione di impieghi o sperimentazioni, fatti dichiarati, categoria solo proposta, proposte del Navigator, presidi. In `inventory` contano solo profili verificati o con categoria confermata, oppure il denominatore non dipende dagli impieghi creati. | MVP 1 | SUITE `v2-score.test.ts` |
| SEC-64 | Registro di tenant consultabile da `auditor` e `caio`, con gli eventi senza impiego: presidi, applicativi, ricalcoli, tentativi respinti. | PROD (MVP 2) | SUITE (quando esisterà l'endpoint) |
| SEC-65 | Gli errori non gestiti si registrano senza parametri delle query né valori dei campi. Le violazioni di vincoli di unicità rispondono 409, non 500. | MVP 1 | SUITE `v2-registry.test.ts` (concorrenza); REVIEW |
| SEC-66 | L'approvazione di un'evidenza tramite decisione approva esattamente la versione valutata dal gate (`evidenceId`), letta con lock nella stessa transazione. | MVP 1 | REVIEW; TEST-INT di concorrenza |

## M. Stato dei requisiti "obbligatori per MVP 1" (verifica del 1 dicembre 2026)

Fonte: esecuzione della suite nell'ambiente dedicato (`tests/scripts/sec-env.ps1`), prove dirette sul database con l'utente `agh_app` e revisione di `backend/src` e `backend/drizzle`.

| Codice | Stato | Evidenza / nota |
|---|---|---|
| SEC-01 | Soddisfatto | Filtro `tenant_id` in ogni query revisionata; RLS `FORCE` su tutte le tabelle di dominio, comprese le nuove (verificato con `agh_app`: 0 righe senza `app.tenant_id`, `INSERT` su un altro tenant rifiutato). In anticipo anche SEC-03. |
| SEC-02, SEC-04, SEC-06 | Soddisfatti | Suite `tenant-isolation`, `auth`, `v2-registry` (anche `/applications`). |
| SEC-05 | Soddisfatto | `controlId`, `ownerId`, `applicationId` di altri tenant o impieghi → 400. |
| SEC-07, SEC-08 | Soddisfatti | Suite `auth`. In modalità produzione: `/demo-users` 404, header ignorato (istanza di prova). Avvio rifiutato con `AUTH_MODE=demo` + `NODE_ENV=production`. |
| SEC-10 | Parziale | Errori nel formato del contratto, senza stack. Fanno eccezione i 414 (ID oltre `maxParamLength`): formato Fastify, con l'URL ripetuto nella risposta. Il 500 sulle corse di unicità non espone dettagli, ma dovrebbe essere 409 (SEC-65). |
| SEC-11, SEC-13 | Soddisfatti (API) | `nosniff`, `no-store`, `X-Frame-Options`, CORS con allow-list. Il frontend in PROD non è stato verificato. |
| SEC-14 | Parziale | Matrice centralizzata, `module.manage` solo CAIO, classificazione solo `compliance`/`caio`. Restano aperti: i fatti che riducono obblighi dichiarati dalla parte governata (SEC-61) e il cambio di `ownerId` senza workflow (T-75). `hr` può caricare evidenze (scostamento dalla matrice proposta, da confermare). |
| SEC-15, SEC-16, SEC-18 | Soddisfatti | Suite `segregation`, `gates-decisions`, `v2-gates-documents`. Il 403 per segregazione precede il 409 del gate e i tentativi respinti sono registrati. |
| SEC-17 | Parziale | Lock sul task e sul controllo all'upload; revisioni e decisioni concorrenti corrette. Resta la TOCTOU sull'approvazione della valutazione del rischio con la decisione (SEC-66). |
| SEC-20, SEC-21 | Soddisfatti | Schemi zod `strict`, `limit` ≤ 100, `bodyLimit` 1 MB. |
| SEC-22 | Parziale | Magic bytes, 25 MB, un file, nomi ripuliti. Aperti: OOXML non validato strutturalmente, macro accettate, markup non rilevato oltre i 2 KB, estensione `.html` conservata nel nome scaricato. |
| SEC-24 (parte MVP 1) | Soddisfatto | SHA-256 e versione calcolati dal server, file mai sovrascritti, download con attachment e `nosniff`. |
| SEC-25 | Parziale | Eventi nella stessa transazione per decisioni, revisioni, impieghi, ricalcoli e presidi. Gli eventi senza impiego (presidi, applicativi) non sono consultabili via API (SEC-64). |
| SEC-26 | Soddisfatto | Nessuna rotta di scrittura; con `agh_app` `UPDATE` su `audit_events` → permesso negato; trigger anche per il proprietario. |
| SEC-28 | Parziale | Regole `score-1.1.0` versionate e dichiarate; score migliorabile per diluizione (SEC-63). |
| SEC-31 | Parziale | `backend/.gitignore` esclude `.env`, `storage/` e `server.log`; `.env.example` senza valori reali; nessuna rotta né log espone variabili d'ambiente (revisione + controllo delle risposte di errore). Però la cartella del progetto non è un repository git e non ha un `.gitignore` alla radice; la chiave reale in `backend/.env` va spostata in un secret manager (o almeno fuori dalla cartella del progetto) prima di qualunque condivisione, e ruotata se il file è mai stato copiato. Il file non è stato aperto. |
| SEC-32 | Parziale | Redaction di `x-demo-user`, `authorization` e `cookie`. Gli errori non gestiti registrano SQL e **parametri** (T-78). |
| SEC-35 | Da verificare | Lockfile presente, `npm ci` documentato. `npm audit` non eseguito in questa fase perché interroga il registro npm esterno: va eseguito in CI. |
| SEC-50, SEC-53, SEC-55 | Soddisfatti | Proposte solo record; fonti presenti; accettare non cambia dati né score (suite `navigator-proposals`, `v2-score`). |
| SEC-56, SEC-59 | Non verificati | Frontend fuori dal perimetro di questa fase. |
| SEC-60 – SEC-63, SEC-65, SEC-66 | Vedi §N (verifica di fase 3) | |

## N. Stato dopo le correzioni (contratto 0.3.0, verifica di fase 3)

Esecuzione completa su seed pulito nell'ambiente dedicato: **287 test, 280 passati, 3 falliti, 4 saltati** (rate limiting e configurazione di produzione si eseguono a parte; il rate limiting passa). I 3 fallimenti corrispondono ai difetti T-81, T-82 e T-84.

| Codice | Stato | Evidenza / nota |
|---|---|---|
| SEC-10 | Soddisfatto | 414 `URI_TOO_LONG` e 431 nel formato del contratto, senza eco dell'URL. |
| SEC-14 | Soddisfatto, con un'eccezione | Le dichiarazioni dell'owner sono proposte. Eccezione: i fatti dichiarati alla **creazione** (T-82). |
| SEC-17 | Parziale | Approvazione della valutazione corretta (lock, evidenza del gate). Aperta la concorrenza tra dichiarazioni (T-81). |
| SEC-22 | Soddisfatto | Struttura OOXML, macro, markup in tutto il file, estensione coerente con il tipo. |
| SEC-25 | Soddisfatto | Eventi delle dichiarazioni e dei presidi; `GET /audit-trail` per CAIO e auditor (anche SEC-64). |
| SEC-28 | Soddisfatto | `score-1.2.0`. |
| SEC-32 | Soddisfatto (per quanto osservabile) | Nessun parametro di query nei log dell'istanza dopo l'intera suite; nessun errore non gestito registrato. |
| SEC-60 | Parziale | Limite dall'avvio, proroga come proposta, sospensione alla scadenza. Aperto: sperimentazione ricreata (T-83). |
| SEC-61 | Parziale | Caso diretto, passaggio per "ignoto", modifiche piccole in sequenza, unione con la proposta aperta, ritiro: corretti. Aperti: concorrenza (T-81) e creazione già ridotta (T-82). |
| SEC-62 | Soddisfatto | Seconda persona per i presidi di governo; workflow del registro a presidio spento. Da migliorare: richieste duplicate (T-84). |
| SEC-63 | Soddisfatto | Nessuna azione senza approvazione ha fatto salire lo score nei test (creazioni, sperimentazioni, categoria proposta, presidi, proposte del Navigator). |
| SEC-64 | Soddisfatto (anticipato) | `GET /audit-trail`, isolato per tenant, 403 per gli altri ruoli. |
| SEC-65 | Soddisfatto | Violazioni di unicità → 409; nessun 500 nella suite. |
| SEC-66 | Soddisfatto (revisione del codice) | `approveEvidenceByDecision` riceve l'`evidenceId` del gate e lo rilegge con lock. |
| SEC-67 (nuovo) | Aperto | Una sola dichiarazione aperta per impiego (lock e vincolo); anteprima ricalcolata alla conferma; i fatti riduttivi dichiarati alla creazione sono proposte. MVP 1. Verifica: SUITE `v3-declarations.test.ts`. |
| SEC-35 | Da verificare | `npm audit` non eseguito (registro esterno). |
| SEC-56, SEC-59 | Non verificati | Frontend fuori perimetro. |

## O. Stato finale (contratto 0.4.0, verifica di fase 4)

Esecuzione completa su seed pulito nell'ambiente dedicato: **295 test, 286 passati, 2 falliti, 7 saltati**. I test saltati sono quelli che si eseguono a parte:
- rate limiting: passa;
- configurazione di produzione: 2 su 2 passano, e l'avvio con `AUTH_MODE=demo` in produzione viene rifiutato;
- 3 test con l'istanza spostata al 15/02/2027: 2 passano, 1 fallisce (T-88).
In tutto 3 difetti aperti: T-87, T-88, T-90.

| Codice | Stato | Nota |
|---|---|---|
| SEC-17 | Soddisfatto | Concorrenza tra dichiarazioni e gara sulla valutazione del rischio verificate. |
| SEC-60 | Parziale | Aperto T-88 (sostituzione di una sperimentazione scaduta e non decisa). |
| SEC-61, SEC-67 | Parziale | Aperto T-87 (categoria alla creazione). Concorrenza, combinazioni di fatti, ordine, unione: chiusi. |
| SEC-62 | Parziale | Aperto T-90 (modifica rilevante agganciata a una verifica nascosta). Seconda approvazione, richieste ripetute, `board_reporting`: chiusi. |
| SEC-35 | Verificato con riserva | `npm audit`: backend 4 *moderate* (solo sviluppo: `drizzle-kit` → `esbuild` ≤ 0.24.2), frontend 0, tests 2 *critical* e 1 *moderate* (solo sviluppo: `vitest` 3.2.4, `tinypool`, `@vitest/mocker`; correzione disponibile in `vitest` 3.2.7). Nessuna vulnerabilità nelle dipendenze di produzione del backend. |

Tutti gli altri requisiti MVP 1 restano come in §M e §N. SEC-56 e SEC-59 (frontend) sono verificati dallo sviluppatore frontend, fuori da questa suite.

## P. Stato finale (contratto 0.5.0, verifica di fase 5)

Tre esecuzioni consecutive senza ripristinare il seed, con ordini casuali diversi (`--sequence.seed` 11, 2222, 987654):
- 299, 298 e 297 test passati su 307;
- **2 falliti, sempre gli stessi** (T-91, T-92);
- 6, 7 e 8 saltati. I saltati in più dopo la prima esecuzione sono test che hanno bisogno di proposte del Navigator in bozza: le proposte del seed si consumano e l'API non permette di crearne. Con `sec-env.ps1 reset` prima dell'esecuzione tornano disponibili.

Giro con l'istanza al 15/02/2027 (`AGH_TIME_TRAVEL=1`): 7 test su 7 passati.

| Codice | Stato | Nota |
|---|---|---|
| SEC-35 | Soddisfatto | `npm audit`: 0 vulnerabilità in backend, frontend e tests. |
| SEC-60 | Soddisfatto, con un residuo basso | T-88 chiusa; resta T-91 (la sostituita continua). |
| SEC-61, SEC-67 | Soddisfatti | T-87 chiusa. |
| SEC-62 | Parziale | T-90 chiusa per `change_management`; aperta T-92 (incidenti, fornitori, Shadow AI, report al board). |

Requisiti MVP 1 ancora aperti o parziali: SEC-62 (T-92) e SEC-31 (chiave reale in `backend/.env`, da spostare in un gestore di segreti prima di qualunque uso con clienti). SEC-56 e SEC-59 sono verificati dallo sviluppatore frontend.

## Q. Wizard (contratto 0.6.0, verifica di fase 6)

Requisiti di sicurezza del Wizard: `docs/analisi/08-wizard/06-integrazione.md` (SEC-W01…W17). In modalità guidata, senza modello, si applicano SEC-W04, SEC-W15 e SEC-W16. Si aggiungono:

| Codice | Requisito | Livello | Stato |
|---|---|---|---|
| SEC-W04 | Tenant, utente e permessi dall'identità; isolamento tra tenant e tra utenti | MVP 1 | Soddisfatto (`v6-wizard`) |
| SEC-W15 | Le risposte diventano fatti solo sul server; voci, schede e righe verificate sulla banca | MVP 1 | Soddisfatto |
| SEC-W16 | Nessuna regola legge il racconto; lettura del racconto obbligatoria prima della conferma | MVP 1 | Parziale: aggirabile con T-93 e con la classificazione a mano |
| SEC-W18 (nuovo) | I fatti e la classificazione nati dal Wizard si confermano **solo** con l'esame (stesso gate di lettura del racconto); nessuna attività di conferma separata | MVP 1 | Aperto (T-93) |
| SEC-W19 (nuovo) | L'esame mostra la proposta e l'esito precedenti, le risposte cambiate e la versione del racconto letta; il racconto è conservato per versione | MVP 1 | Aperto (T-94) |
| SEC-W20 (nuovo) | Una sessione fermata per uso vietato resta visibile negli esami successivi dello stesso autore o progetto | MVP 1 | Aperto (T-95) |
| SEC-W21 (nuovo) | Testi liberi senza caratteri di controllo (400, mai 500) | MVP 1 | Aperto (T-96) |
| SEC-68 (nuovo) | Gli elenchi di attività sono paginati e dichiarano il totale; nessuna attività aperta resta invisibile per troncamento (T-98) | MVP 1 | Aperto |
| SEC-W22 (nuovo) | Sessioni inattive con scadenza; limite di sessioni aperte per utente; l'owner può sbloccare il proprio impiego | PROD | Aperto (T-97) |
| SEC-W23 (nuovo) | Regole del Wizard conservate per versione, oppure segnalazione evidente se una sessione è valutata con regole diverse da quelle della sua banca | PROD | Aperto (dichiarato dallo sviluppatore) |

Specifica OpenAPI (`backend/openapi.yaml` 0.6.0), validata con Redocly CLI 1.25.11 (regole `recommended`):
- **valida**, nessun errore, 57 avvisi: 38 operazioni senza `operationId`, 10 tag senza descrizione, 7 operazioni senza risposte 4xx documentate, licenza assente, server di esempio;
- le 34 rotte del codice e quelle dello spec coincidono.

## R. Stato dopo il contratto 0.6.1 (verifica di fase 7)

| Codice | Stato | Nota |
|---|---|---|
| SEC-W16, SEC-W18 | Soddisfatti, con un residuo | Esame unica via mentre è aperto; resta T-100 (sostituzione). |
| SEC-W19 | Soddisfatto | Versioni del racconto, differenze, segnali. |
| SEC-W20 | Soddisfatto | Con allarmi superflui (bassa). |
| SEC-W21, SEC-W22, SEC-68 | Soddisfatti | — |
| SEC-W23 | Soddisfatto (dichiarato) | Proposta congelata dopo l'invio e `rulesCheck`; banca con impronta verificata all'avvio (prova di alterazione: avvio rifiutato). |
| SEC-62 | **Riaperto** | T-99: la data di attivazione si sposta con una `PATCH` senza effetto e i lavori aperti restano nascosti. |
| SEC-W24 (nuovo) | Aperto | Con un esame del Wizard aperto, l'impiego non si sostituisce né si ritira (T-100). |
| SEC-W25 (nuovo) | Da decidere | Abbassare una classificazione nata da un esame richiede un nuovo esame con lettura del racconto (T-101). |

OpenAPI 0.6.1 (Redocly CLI 1.25.11, regole `recommended`): **valida**, 1 avviso (una operazione senza risposta 4xx documentata); le 37 rotte del codice e dello spec coincidono.

Suite su seed pulito, tre esecuzioni consecutive con ordini diversi (`--sequence.seed` 13, 8080, 31337):
- 328, 327 e 323 test passati su 336;
- **2 falliti, sempre gli stessi** (T-99, T-100);
- 6, 7 e 11 saltati (proposte del Navigator consumate, rate limiting, configurazione di produzione, prove con la data spostata).

Dalla fase 7 i test del Wizard chiudono le proprie sessioni alla fine (`cleanupSessions`), così la suite non esaurisce il limite di 20 sessioni aperte. I controlli sugli elenchi di attività seguono la paginazione (`allTodo`).

## S. Stato dopo i contratti 0.6.2 e 0.6.3 (verifica di fase 8)

| Codice | Stato | Nota |
|---|---|---|
| SEC-62 | Soddisfatto | T-99 chiusa (latenza alla nascita). |
| SEC-W24 | Soddisfatto | T-100 chiusa. |
| SEC-W25 | Soddisfatto | T-101 chiusa: abbassare dopo un esame richiede un nuovo esame. |
| SEC-W26 (nuovo) | Aperto | La lettura registrata nel registro riporta versione, citazione e risposte; l'auditor può leggere l'esame (T-102). |
| SEC-W27 (nuovo) | Da decidere | Anche gli esami routine richiedono una citazione del racconto che sostenga l'esito (T-103). |

OpenAPI 0.6.3 (Redocly CLI 1.25.11, regole `recommended`): **valida, nessun avviso**; le 37 rotte del codice e dello spec coincidono.

Esiti della suite (fase 8):
- prima dei test nuovi, su seed pulito: 330, 329 e 325 passati su 336, **0 falliti**, 6, 7 e 11 saltati: la suite esistente conferma le correzioni;
- con `v8-wizard-r4` (344 test): 337, 336 e 332 passati, **1 fallito sempre lo stesso** (T-102, lettura non registrata in modo verificabile), 6, 7 e 11 saltati.

## T. Stato finale (contratto 0.6.4, verifica di fase 9)

| Codice | Stato | Nota |
|---|---|---|
| SEC-W26 | Soddisfatto | Lettura registrata con versione, impronta, citazione e risposte; esame in sola lettura per l'auditor. |
| SEC-W27 | Soddisfatto | Citazione obbligatoria per gli esiti sotto «alto rischio». |
| SEC-W28 (nuovo) | Aperto | La consultazione dei racconti da parte dell'auditor lascia un evento (T-105). |
| SEC-19, SEC-08 | Soddisfatti | Rieseguiti in questo giro. |
| SEC-35 | Soddisfatto | `npm audit`: 0 vulnerabilità in backend, frontend, tests. |

OpenAPI 0.6.4 (Redocly CLI 1.25.11, regole `recommended`): **valida, nessun avviso**; le 39 rotte del codice e dello spec coincidono.

Esiti della suite (fase 9):
- suite della fase 8 (344 test), tre ordini su seed pulito: 338, 337 e 333 passati, **0 falliti**, 6, 7 e 11 saltati;
- con `v9-wizard-audit` (350 test): 343, 342 e 338 passati, **1 fallito sempre lo stesso** (SEC-W28, consultazioni dell'auditor non registrate), 6, 7 e 11 saltati.

Giri speciali: rate limiting passato; produzione 2/2 e avvio rifiutato con `AUTH_MODE=demo`; data spostata 7/7 e annullamento dell'esame alla scadenza della sperimentazione verificato; scadenza delle sessioni a 30 giorni verificata (simulata nel database dedicato).

