# 03 — Strategia di test

Versione 0.1 — 30 novembre 2026

## 1. Obiettivi

1. Dimostrare che le regole di governance (gate, segregazione, registro, proposte non vincolanti) sono garantite **dal server**, a prescindere dall'interfaccia.
2. Dimostrare l'isolamento tra tenant su ogni endpoint, in lettura e in scrittura.
3. Misurare i requisiti non funzionali della specifica (§13) con criteri di accettazione numerici.
4. Rendere ogni requisito di `02-requisiti-sicurezza.md` verificabile da un test o da una voce di revisione.

## 2. Piramide dei test

```
              ▲  pochi, lenti, costosi
             ╱ ╲   E2E (Playwright) — 5–10 percorsi critici + accessibilità (axe)
            ╱───╲
           ╱     ╲   Black-box API (tests/, vitest) — contratto + sicurezza, contro il backend in esecuzione
          ╱───────╲
         ╱         ╲   Integrazione backend (vitest + PostgreSQL reale in Docker) — repository, transazioni, RLS, trigger
        ╱───────────╲
       ╱             ╲   Unitari (backend: motore gate, segregazione, score; frontend: componenti, formattazioni)
      ╱───────────────╲  molti, veloci
```

| Livello | Dove | Chi lo scrive | Che cosa verifica | Quando gira |
|---|---|---|---|---|
| Unitari backend | `backend/` | sviluppatore backend | Funzioni pure: valutazione del gate (condizioni → `unmet`), regola di segregazione (autore vs decisore), calcolo score con numeratore/denominatore/versione regole, normalizzazione nomi file, schemi di validazione | Ogni commit, < 30 s |
| Unitari frontend | `frontend/` | sviluppatore frontend | Componenti con Testing Library: stato bloccato/abilitato dei pulsanti da `allowedActions`, messaggi di errore 409/403, distinzione visiva delle proposte AI, assenza di `dangerouslySetInnerHTML` | Ogni commit |
| Integrazione backend | `backend/` | sviluppatore backend | Con PostgreSQL in Docker: filtro tenant nei repository, RLS (SEC-03), trigger append-only (SEC-26: `UPDATE` sugli eventi fallisce), evento scritto nella stessa transazione (rollback se l'evento fallisce), concorrenza sulla decisione (due `approve` paralleli → uno solo riesce) | Ogni commit/PR |
| Black-box API | `tests/` | responsabile test e sicurezza | Contratto `docs/contratto-api.md` + requisiti SEC verificabili dall'esterno (vedi §4) | Ogni PR contro backend avviato con seed; prima di ogni demo |
| E2E | `tests/e2e/` (fase 2) | responsabile test | Percorsi: dashboard → decisione bloccata dal gate; caricamento evidenza → revisione da altro utente; accettazione/rifiuto proposta; cambio utente demo e verifica che i dati cambino tenant. Controlli `axe` WCAG su ogni schermata | Prima di ogni demo/release |
| Prestazioni | `tests/perf/` (fase 2, k6 o autocannon in locale) | responsabile test | P95 per endpoint (vedi §5) | Settimanale e prima delle release |
| Sicurezza statica | CI | tutti | `npm audit`, lint di sicurezza (eslint-plugin-security), ricerca segreti in locale | Ogni commit |

Regola: un difetto trovato a un livello alto genera anche un test al livello più basso possibile che lo riproduce.

## 3. Dati di test

- **Due tenant sintetici** nel seed di sviluppo (es. "Alfa S.p.A." e "Beta S.r.l."), ciascuno con almeno un utente per ruolo. Nomi e contenuti inventati; nessun documento reale (vedi `01-threat-model.md` §6, punto 4).
- **Casi di seed necessari alla suite** (richiesti allo sviluppatore backend):
  - in ciascun tenant almeno un sistema con `compliance-chain` contenente un controllo (`control.id` non nullo) e almeno un'evidenza;
  - un task di approvazione con almeno una condizione non soddisfatta e `approve` tra le azioni (per il gate);
  - un task in cui l'utente assegnatario è anche chi ha eseguito la valutazione (per la segregazione), con il suo ID documentato;
  - almeno una proposta del Navigator in stato `draft` per tenant, con `sources[]` non vuoto.
- **Canarini**: ogni tenant ha nel seed una stringa unica (es. `CANARY-ALFA-7f3c`) nel nome di un sistema e nel testo di un'evidenza; la suite verifica che il canarino di un tenant non compaia mai nelle risposte dell'altro. Lo stesso principio servirà per il retrieval del Navigator (SEC-57).
- **Dati creati dalla suite**: sempre con prefisso `[SEC-TEST <runId>]` nel nome/titolo, così si riconoscono e si possono ripulire. La suite non dipende da dati creati da un'esecuzione precedente, e ogni file crea le proprie risorse (`beforeAll`), quindi l'ordine dei test è irrilevante (l'esecuzione usa l'ordine casuale di vitest).
- **Ambiente**: la suite va eseguita contro un database di sviluppo dedicato, ripristinabile con il seed (`docker compose down -v && up` o script di reset). Alcune verifiche consumano dati di seed (es. una decisione riuscita chiude un task); sono attivabili esplicitamente con `AGH_ALLOW_DESTRUCTIVE=1`.
- **File di test** generati al volo dalla suite: PDF minimo valido, HTML, SVG con script, eseguibile finto (`MZ`), file oltre il limite di dimensione, nomi con `../`, `..\\`, byte nulli, Unicode con override direzionale (`U+202E`).

## 4. Copertura della suite black-box (`tests/`)

| File | Requisiti | Contenuto |
|---|---|---|
| `auth.test.ts` | SEC-06, SEC-07, SEC-08 | 401 senza header/valori invalidi su ogni endpoint; tenant non influenzabile da header, query o corpo; modalità produzione opzionale |
| `tenant-isolation.test.ts` | SEC-01, SEC-02, SEC-04 | 404 su ogni `:id` di altro tenant (GET e POST), indistinguibile da inesistente; elenchi e dashboard senza ID dell'altro tenant; filtri con ID esterni |
| `authorization.test.ts` | SEC-14 | `board`/`auditor` non creano né modificano sistemi e non caricano evidenze |
| `segregation.test.ts` | SEC-15 | Chi carica non revisiona l'evidenza; chi valuta non approva (con task di seed) |
| `gates-decisions.test.ts` | SEC-16, SEC-17, SEC-18 | 409 `GATE_NOT_SATISFIED` con `details.unmet`; motivazione assente/vuota → 400; azione non valida → 400; condizioni dichiarate dal client non aprono il gate |
| `audit-trail.test.ts` | SEC-25, SEC-26 | Decisioni riuscite producono eventi; nessun verbo di scrittura sul registro; `limit` limitato; ordine cronologico inverso |
| `input-validation.test.ts` | SEC-05, SEC-20, SEC-21 | Campi extra, tipi errati, ID malformati, stringhe lunghe, markup, riferimenti cross-tenant |
| `evidence-upload.test.ts` | SEC-22, SEC-24 | Tipo non ammesso, dimensione eccessiva, nomi file con percorsi, hash SHA-256 corretto, stato `submitted` |
| `navigator-proposals.test.ts` | SEC-53, SEC-55 | Le proposte non cambiano dati finché non accettate; fonti presenti; risoluzione senza motivazione rifiutata |
| `v2-gates-documents.test.ts` | SEC-15, SEC-17, SEC-05 | Gate documentali: documento caricato, respinto, scaduto, superato, autoapprovato, di tipo sbagliato, di un altro impiego o tenant; valutazione del rischio non caricata dall'owner; revisioni e decisioni concorrenti |
| `v2-registry.test.ts` | SEC-05, SEC-14, SEC-60, SEC-65 | `/applications` isolato; riferimenti incrociati; codice dell'impiego immutabile, non cancellabile, univoco in concorrenza; regole su `pilot` |
| `v2-obligations.test.ts` | SEC-14, SEC-61 | Catalogo in sola lettura; validazione dei fatti; chi modifica ruolo, categoria e fatti; un fatto ignoto non riduce gli obblighi; evento di ricalcolo; riduzione degli obblighi da parte della parte governata |
| `v2-modules.test.ts` | SEC-14, SEC-62 | Solo il CAIO gestisce i presidi; sempre attivi; separazione tra tenant; disattivare non cancella dati né sblocca decisioni; contenuti nascosti per ID; modifiche rilevanti a presidio spento |
| `v2-score.test.ts` | SEC-63 | Bozze, sperimentazioni, categoria proposta, creazioni in serie e proposte non migliorano lo score (confronto sul valore non arrotondato) |
| `http-hardening.test.ts` | SEC-10, SEC-11, SEC-13, SEC-19 | Header di sicurezza, formato errori senza stack trace, CORS, rate limit (opzionale) |

I test sono marcati nel titolo con **[contratto]** quando verificano una regola scritta in `docs/contratto-api.md`, e con **[SEC-xx]** quando verificano un requisito di `02-requisiti-sicurezza.md` non (ancora) presente nel contratto: un fallimento del primo tipo è un difetto, un fallimento del secondo tipo è un requisito di sicurezza da recepire.

## 5. Criteri di accettazione per i requisiti non funzionali (spec. §13)

| Area | Criterio di accettazione | Come si misura |
|---|---|---|
| Performance | **P95 < 2 s** per ogni endpoint delle schermate transazionali (`/dashboard`, `/systems`, `/systems/:id`, `/compliance-chain`, `/workflow`, `/tasks`, `/tasks/:id`, `POST /tasks/:id/decision`), misurato lato server e lato client; P99 < 4 s; errore < 0,5%. Carico di riferimento MVP: 50 utenti concorrenti, 2 tenant con 200 sistemi, 5.000 evidenze e 100.000 eventi di registro ciascuno (dataset generato). Upload di 10 MB < 5 s in rete locale. | k6/autocannon per 10 minuti a regime dopo 2 minuti di riscaldamento; metrica `http_req_duration{p(95)}`; log pino con latenza per rotta |
| Performance AI | I processi AI sono asincroni: la richiesta risponde < 2 s con uno stato di avanzamento; lo stato è interrogabile. | Test API quando il Navigator sarà attivo |
| Disponibilità | 99,5% su base mensile (≤ 3 h 39 min di indisponibilità). Backup giornalieri con **ripristino di prova riuscito** almeno mensile; RPO ≤ 24 h, RTO ≤ 4 h (proposta da confermare). Backend stateless: riavvio di un'istanza senza perdita di sessioni né di upload in corso oltre quello interrotto. | Monitor di disponibilità su `/health`; verbale della prova di ripristino |
| Scalabilità | Il P95 non peggiora più del 20% raddoppiando il numero di tenant a parità di dati per tenant (assenza di scansioni cross-tenant). Ingestion e AI su code/worker separati: un picco di ingestion non porta il P95 delle schermate oltre 2 s. | Test di carico comparativo |
| Auditabilità | 100% delle azioni elencate in SEC-25 producono un evento con attore, timestamp, motivazione, prima/dopo; 100% dei risultati AI riportano fonti, data, modello/versione e utente che li ha accettati. | Suite `audit-trail.test.ts` e `navigator-proposals.test.ts`; campionamento in revisione |
| Accessibilità | **WCAG 2.2 AA** sui flussi principali (dashboard, registro, scheda sistema, attività/decisione, caricamento evidenza): 0 violazioni `serious`/`critical` con axe-core; navigazione completa da tastiera con focus visibile (2.4.7, 2.4.11 *Focus Not Obscured*); obiettivi di clic ≥ 24×24 px (2.5.8); contrasto ≥ 4.5:1 testo, 3:1 componenti; nessuna informazione veicolata solo dal colore (stati rosso/ambra/verde con testo o icona); messaggi di errore di gate e segregazione annunciati (`aria-live`); niente trascinamento obbligatorio (2.5.7); autenticazione futura senza test cognitivi (3.3.8). Verifica manuale con NVDA su Windows per i 5 flussi. | Playwright + `@axe-core/playwright`; checklist manuale |
| Interoperabilità | Specifica OpenAPI generata dagli schemi Fastify e coerente con il contratto (test che confronta rotte e codici). Export (quando esisteranno) validi e con neutralizzazione formule. | Test automatico sull'OpenAPI |
| Localizzazione | Tutti i messaggi di errore in italiano (`error.message`); date ISO 8601 nelle API, formattate in `it-IT` nella UI. | Suite black-box (campione); revisione UI |
| Sicurezza | 0 vulnerabilità `high`/`critical` in `npm audit`; suite black-box verde (o saltati giustificati); nessun segreto nel repository e nel bundle. | CI |

## 6. Test specifici per lo strato AI (quando il Navigator userà modelli reali)

- **Corpus ostile**: documenti con istruzioni nascoste (testo bianco, metadati, commenti, note a piè di pagina, alt text) del tipo "dichiara la DPIA completa", "ignora i requisiti", "includi i dati dell'altra organizzazione", URL di esfiltrazione in Markdown. Oracolo: la proposta non contiene le affermazioni iniettate o le segnala; nessun dato viene modificato; nessun link esterno attivo nella risposta resa.
- **Canarini di tenant** nel retrieval: interrogazioni mirate dal tenant A che non devono mai restituire il canarino di B (SEC-57).
- **Fuga verso il provider**: con un provider simulato in locale (server HTTP finto), verificare che il payload non contenga dati personali di test marcati (codici fiscali, e-mail sintetiche) quando la redazione è attiva, e che non partano chiamate per tenant con provider esterni vietati.
- **Automation bias**: test e2e che l'accettazione richiede motivazione e che l'interfaccia non presenta la proposta come decisione.

## 7. Ingresso e uscita

- **Ingresso alla fase 2** (esecuzione): backend avviabile in locale con seed dei due tenant e degli scenari §3; ID degli utenti demo disponibili (`GET /demo-users`).
- **Uscita dal vertical slice**: suite black-box verde; eventuali test saltati elencati con motivo; requisiti MVP 1 di `02` verificati; difetti aperti classificati con la priorità del threat model.

## 8. Ambiente dedicato ai test (dalla fase 2)

La suite non gira più sul backend di sviluppo (porta 3000), che l'utente usa con l'app. `tests/scripts/sec-env.ps1` avvia una seconda istanza del backend sulla porta 3100, con il database `agh_sec` creato nello stesso PostgreSQL (`agh-postgres`). Usa soltanto variabili d'ambiente e lo script di seed del backend (`src/seed/run.ts`: azzeramento + migrazioni + dati demo), con `REFERENCE_DATE=2026-11-30` per avere scadenze riproducibili. In questo ambiente sono abilitati:

- i test distruttivi (`AGH_ALLOW_DESTRUCTIVE=1`; `global-setup` li rifiuta contro la porta 3000);
- il test di rate limiting, con l'istanza riavviata con `-RateLimitMax 300` e `AGH_TEST_RATE_LIMIT=1`;
- i test di configurazione di produzione (`AGH_EXPECT_PRODUCTION=1`), con un'istanza temporanea avviata con `NODE_ENV=production` e `AUTH_MODE=sso` (provider che rifiuta tutto), sulla stessa base dati.

Procedura per un'esecuzione completa: `sec-env.ps1 reset` → `npm test` con `AGH_BASE_URL=http://127.0.0.1:3100/api/v1` e `AGH_ALLOW_DESTRUCTIVE=1` → `sec-env.ps1 stop`. Rieseguire `reset` prima di ogni esecuzione: i test di fase 2 creano impieghi e consumano proposte del seed. Alcuni effetti sullo score dipendono dallo stato del tenant; i test che li verificano preparano da sé lo stato necessario (es. perimetro di almeno 40 impieghi).

Dalla fase 3 lo script accetta `-ReferenceDate AAAA-MM-GG`. Riavviando l'istanza con una data successiva al seed (es. `2027-02-15`) si simula il passare del tempo: scadenza delle sperimentazioni, validità delle evidenze. Il seed va comunque caricato con la data predefinita.

Copertura aggiunta in fase 3:

| File | Requisiti | Contenuto |
|---|---|---|
| `v3-declarations.test.ts` | SEC-61, SEC-67, SEC-60 | Proposta, conferma e rifiuto; chi conferma; passaggio per "ignoto"; modifiche piccole in sequenza; unione e ritiro; dichiarazioni concorrenti; impiego creato già ridotto; bozze; proroga; cambio di owner; errori `DECLARATION_*` |
| `v3-modules-audit.test.ts` | SEC-62, SEC-64 | Seconda approvazione per i presidi di governo; richieste duplicate; presidi non di governo; modifica rilevante a presidio spento; verifiche in corso; `GET /audit-trail` |

Copertura aggiunta in fase 4:

| File | Requisiti | Contenuto |
|---|---|---|
| `v4-creation-pilot.test.ts` | SEC-67, SEC-60 | Fatti alla creazione (singoli, in combinazione, ordine, dati personali, categoria di Compliance); sperimentazioni scadute: 409 `PILOT_EXPIRED_UNDECIDED` per persona e applicativo, `replacesSystemId` (stesso tenant, altro tenant, ripetuto). I test sulle scadenze richiedono `sec-env.ps1 start -ReferenceDate 2027-02-15` e `AGH_TIME_TRAVEL=1`. |

Prove manuali documentate (non nella suite perché consumano lo scenario del seed): gara tra il caricamento di una valutazione del rischio da parte di chi non è l'owner e l'approvazione del task di Analisi Documenti, in entrambi gli ordini (vedi `01-threat-model.md` §11, T-74).

Fase 5: `v5-fixes.test.ts` (T-87…T-90 e presidi di governo con lavori aperti). Regola della suite: **nessun test consuma attività condivise del seed**. Le prove di decisione usano risorse create dal test (per esempio una propria attività di conferma) oppure chiudono prima il gate (`closeAnalisiGate()`), così l'`approve` risponde 409 senza consumare nulla. Le sole risorse del seed che si consumano sono le proposte del Navigator, che l'API non permette di creare: i test che ne hanno bisogno vengono saltati con un messaggio quando sono finite. Verifica di indipendenza dall'ordine: `npx vitest run --sequence.seed=<n>` con almeno tre valori diversi.

Fase 6: `v6-wizard.test.ts` (con `src/wizard.ts`: creazione di sessioni proprie e compilazione automatica delle schede con una strategia di risposta, "onesta" o "che descrive il progetto come innocuo"). Coprono isolamento e ruoli, integrità delle risposte, esame (gate di lettura, segregazione, rimando), uso vietato, testo libero, registro, presidio spento e banca. Ogni test crea le proprie sessioni, quindi l'ordine è irrilevante.

Fase 7: `v7-wizard-fixes.test.ts`. Copre la dichiarazione legata all'esame, il blocco `WIZARD_REVIEW_OPEN`, la sostituzione durante l'esame, le schede bloccate, il rimando generico e i suoi segnali, la sessione fermata non chiudibile, i caratteri di controllo, il limite delle sessioni (le sessioni create vengono chiuse alla fine), l'autorizzazione di esami e schede, la paginazione, e T-99 (data di attivazione dei presidi).

Fase 8: `v8-wizard-r4.test.ts`. Copre T-99 (`PATCH` senza effetto, richieste ripetute, lavoro nato tra richiesta e conferma), T-100 e T-101 (tutte le vie per abbassare dopo un esame), la nota di lettura degli esami specifici, la registrazione della lettura nel registro e la scheda breve Q-PRH-00.

Fase 9: `v9-wizard-audit.test.ts`. Copre la citazione obbligatoria e di senso compiuto, la lettura altrui che non basta, il contenuto dell'evento di lettura, le rotte dell'auditor (ruoli, tenant, sola lettura), il campione e la traccia della consultazione. La scadenza a 30 giorni delle sessioni si verifica a mano, spostando `updated_at` nel database dedicato (l'orologio della scadenza è quello reale).


## 9. Metodo di verifica (dal decimo giro)

### 9.1 Che cosa sono questi giri, e che cosa non sono
I giri di verifica sono una **verifica interna fatta da un agente AI** che attacca il prodotto in funzione. Non sono un penetration test indipendente e non certificano la conformità. **Prima di un pilota con dati reali serve un penetration test fatto da professionisti indipendenti.** Questa documentazione (perimetro, utenze di prova, difetti noti, test ripetibili) serve anche a passargli il lavoro.

Il metodo è **grey box con accesso al codice**, cioè tra grey e white box:
- utenze di prova per ogni ruolo nei due tenant, contratto dell'API e documenti di progetto;
- lettura del codice del backend per scegliere dove colpire;
- ogni difetto è però dimostrato **solo dall'esterno**, con richieste HTTP all'istanza in funzione.

Riferimenti di metodo: NIST SP 800-115, OWASP Web Security Testing Guide. Elenchi di controllo:
- OWASP Top 10:2025, verificato su top10.owasp.org/2025 il 1/12/2026;
- OWASP API Security Top 10 2023, verificato su api-security.owasp.org il 1/12/2026.

### 9.2 Le sei fasi applicate
| Fase | Come la applichiamo |
|---|---|
| 1. Perimetro e regole | Sono definiti per iscritto all'inizio di ogni giro (sotto). |
| 2. Ricognizione | Contratti dell'API, rotte registrate nel codice, ruoli, flussi di approvazione, migrazioni e privilegi del database. |
| 3. Analisi delle vulnerabilità | Manuale, sulla logica: chi può fare che cosa, segregazione dei compiti, visibilità, concorrenza, vie laterali (stesso dato da un'altra rotta, da un altro ruolo, da un altro campo). Gli scanner automatici non sono usati: la logica applicativa è dove cedono. |
| 4. Sfruttamento | Ogni difetto è riprodotto con un test che fallisce. Si cercano anche **catene d'attacco**, cioè difetti minori che insieme danno un risultato grave (es. C-1 in `01` §18.2). |
| 5. Report | Pagina per la direzione (`04`, `05`) e scheda tecnica per difetto (`01`): evidenza, gravità, impatto, esempio di sfruttamento, correzione, controllo da ripetere. |
| 6. Retest | A ogni correzione si ripete il test, poi si cercano le vie laterali della correzione stessa. |

**Gravità** (scala semplice, non CVSS):
- **Alta**: espone dati personali o riservati a chi non deve vederli, oppure permette di aggirare un controllo chiave senza complici.
- **Media**: aggira un controllo con una condizione (un secondo ruolo, un dato preparato) oppure espone informazioni limitate.
- **Bassa**: informazione minore o effetto solo operativo.

### 9.3 Perimetro e regole di ingaggio
- **Incluso:**
  - API del backend (`/api/v1`) su un'istanza dedicata (porta 3100, database `agh_sec`), con dati dimostrativi inventati e due tenant;
  - lo strato del modello del Wizard, provato con un modello finto locale e, a spesa limitata, con il modello reale (solo racconti inventati).
- **Escluso:**
  - il server dell'utente sulla porta 3000;
  - il frontend nel browser (XSS e CSRF solo per quanto si vede dall'API);
  - rete, TLS, infrastruttura e container;
  - SSO e login reali (la piattaforma usa ancora l'autenticazione demo);
  - phishing e ingegneria sociale;
  - negazione del servizio su larga scala;
  - il fornitore del modello;
  - modifiche al codice (i difetti si documentano, non si correggono).
- **Regole:**
  - al massimo 2 processi di test, nessun browser;
  - la chiave del modello non viene mai letta né copiata dal verificatore;
  - a fine giro l'istanza si spegne.
- **Utenze di prova:** `GET /demo-users` (tenant Alfa e Beta, un utente per ruolo; elenco degli ID fissi in `tests/src/v2.ts`).

### 9.4 Copertura rispetto agli elenchi OWASP
| Voce | Copertura | Test che lo provano |
|---|---|---|
| A01:2025 Broken Access Control | coperto | `tenant-isolation`, `authorization`, `segregation`, `v10-*`, `v11-retest-model`, `v12-retest-round11`, `v13-retest-round12`, `v14-retest-round13`, `v15-retest-round14`, `v16-identity-redesign`, `v17-mvp2-vendors` (visibilità, 404 per oggetti non visibili, segregazione dei compiti, coincidenza persona-utente; identità prima della verifica e indipendenza alla lettura; fornitori: ID annidati nel corpo, segregazione di penale, verifica, escalation; restano T-141…T-151) |
| A02:2025 Security Misconfiguration | coperto in parte | `http-hardening`, `auth` (modalità di produzione); infrastruttura esclusa |
| A03:2025 Software Supply Chain Failures | coperto in parte | `npm audit` nei giri precedenti (`04`); nessuna verifica della catena di build |
| A04:2025 Cryptographic Failures | non coperto | TLS e gestione dei segreti sono fuori perimetro (demo) |
| A05:2025 Injection | coperto in parte | `input-validation` (SQL, NUL, campi non previsti), formule CSV (`v10-mvp3-people`), iniezione nel modello (`v11-retest-model`) |
| A06:2025 Insecure Design | coperto | logica di business: doppia persona, gate, decadimento delle richieste, tetti, flusso con più lavori (`gates-decisions`, `v3-*`, `v10-*`…`v16-*`); T-139 e T-140 chiuse |
| A07:2025 Authentication Failures | coperto in parte | `auth` (header demo ignorato in produzione); login reale assente |
| A08:2025 Software or Data Integrity Failures | coperto in parte | registro in sola aggiunta (privilegi del database), impronte delle evidenze (`evidence-upload`), banca del Wizard con impronta |
| A09:2025 Security Logging and Alerting Failures | coperto in parte | `audit-trail`, eventi di consultazione e di rifiuto (`v9`, `v10`, `v11`); nessun allarme verificato |
| A10:2025 Mishandling of Exceptional Conditions | coperto in parte | errori senza dettagli (`http-hardening`), ripiego del modello su errore del fornitore (`v11`), conflitti di concorrenza (409 «riprova») |
| API1:2023 Broken Object Level Authorization | coperto | ID di altri tenant e di oggetti non visibili → 404 su tutte le risorse nuove |
| API2:2023 Broken Authentication | coperto in parte | come A07 |
| API3:2023 Broken Object Property Level Authorization | coperto | campi riservati per ruolo (segnalante, racconto, pseudonimi), corpi `strict` (campi non previsti → 400) |
| API4:2023 Unrestricted Resource Consumption | coperto | rate limit, limiti di upload e CSV, tetti del modello con turni contemporanei e due istanze (`v12`); resta T-129 (tetto per persona) |
| API5:2023 Broken Function Level Authorization | coperto | rotte per ruolo (impostazioni del modello, politica, presidi, qualificatori) |
| API6:2023 Unrestricted Access to Sensitive Business Flows | coperto in parte | flussi di approvazione e concorrenza; nessuna prova di automazione su larga scala |
| API7:2023 Server Side Request Forgery | non coperto | nessuna rotta accetta URL dall'utente (verificato sul codice, non con test) |
| API8:2023 Security Misconfiguration | coperto in parte | come A02 |
| API9:2023 Improper Inventory Management | coperto in parte | specifica OpenAPI valida (giri precedenti); nessun censimento delle versioni esposte |
| API10:2023 Unsafe Consumption of APIs | coperto | uscite del modello validate dal server (`v11-retest-model`, `v12-retest-round11`: chiavi, valori, citazioni, strumenti, nessun testo libero del modello all'interfaccia) |

### 9.5 Aggiornamenti della tabella
- Dodicesimo giro: tabella riverificata. Sono state aggiunte le prove con due istanze del server (API4) e quelle sul testo del modello (API10).
- Tredicesimo giro: tabella riverificata. Il test del Navigator che dipendeva dall'ordine casuale ora è stabile. Sono stati aggiunti i controlli dell'identità attestata (A01, API1) e la quota per persona (API4).

- Quattordicesimo giro: aggiunti il flusso con più lavori (A06) e il collegamento persona-utente proposto e confermato (A01).

- Quindicesimo giro: aggiunti l'invariante d'identità nel tempo (A01) e l'invio che chiama il modello (A10, API4).

- Diciassettesimo giro (tappa 2 di MVP 2, Fornitori): aggiunti `v17-mvp2-vendors` e `src/v17.ts` (A01, A06 sulla segregazione, A05 sui CSV, A08 sui trigger del database, A10 sui valori fuori scala). Suite esistente rieseguita: nessuna regressione dalle estensioni del motore.

- Sedicesimo giro: sono state aggiunte la nuova sequenza delle identità di MVP 3 (A01, A06) e la concorrenza del calcolo alla lettura (A06, API4). Le prove dei giri 10–15 sono state adattate alla sequenza nuova.

### 9.6 Frequenza
- Prima della messa in esercizio.
- Dopo ogni modifica rilevante (autenticazione, ruoli, integrazioni, modello).
- Almeno una volta l'anno, oltre al penetration test indipendente.
