<p align="center">
  <img src="docs/img/banner-it.png" alt="AI Governance Hub: Leo e Sofi attorno al tavolo del governo dell’AI" width="100%">
</p>

<p align="center"><b>Italiano</b> · <a href="README.en.md">English</a></p>

<h1 align="center">AI Governance Hub</h1>

<p align="center">
  <b>Quanti sistemi di intelligenza artificiale usa la tua organizzazione? E chi ne risponde?</b><br>
  Una piattaforma web, aperta e gratuita, per rispondere a queste due domande con parole semplici.
</p>

<p align="center">
  <a href="https://ai-governance-hub-italia.netlify.app/">🌐 Sito</a> ·
  <a href="https://ai-governance-hub-demo-it.netlify.app/">🧪 Demo con dati finti</a> ·
  <a href="website/manuale/AI-Governance-Hub-Manuale.pdf">📘 Manuale illustrato</a> ·
  <a href="docs/installazione.md">🚀 Installazione</a> ·
  <a href="#che-cosa-fa-oggi">✨ Che cosa fa</a> ·
  <a href="#sicurezza-a-che-punto-siamo">🔒 Sicurezza</a>
</p>

## Ciao, siamo Leo e Sofi 👋

Ti accompagniamo noi. L’idea è semplice:

1. **Racconti un progetto** al **Wizard AI Act**, con parole tue. Bastano tre righe.
2. **Ricevi una proposta**: come si inquadra rispetto al regolamento europeo sull’AI, che cosa serve e perché.
3. **Ognuno vede la sua pagina**: che cosa tocca a lui oggi, entro quando e perché.
4. **Tutto resta scritto**: chi ha deciso, quando e con quale motivo.

Le decisioni restano sempre alle persone: la piattaforma le aiuta a non perderle.

<table>
  <tr>
    <td width="33%"><img src="website/manuale/img/it/wz-proposta.png" alt="Il Wizard AI Act propone l’inquadramento di un progetto"></td>
    <td width="33%"><img src="website/manuale/img/it/dash-caio.png" alt="La Dashboard dice che cosa tocca a te oggi"></td>
    <td width="33%"><img src="website/manuale/img/it/mappa.png" alt="La mappa dei rischi degli impieghi di AI"></td>
  </tr>
  <tr>
    <td align="center"><b>Il Wizard AI Act</b><br>Racconti, rispondi, ricevi la proposta</td>
    <td align="center"><b>La tua Dashboard</b><br>«Tocca a te: 3 cose»</td>
    <td align="center"><b>La mappa dei rischi</b><br>Ogni impiego ha un responsabile</td>
  </tr>
</table>

## Guardala in azione 🎬

<p align="center">
  <a href="docs/video/Giulia-IT.mp4"><img src="docs/img/video-giulia-it.jpg" alt="Video dimostrativo: seguiamo Giulia, responsabile di un progetto" width="80%"></a><br>
  <b><a href="docs/video/Giulia-IT.mp4">▶ Guarda il video (4 minuti)</a></b> · <a href="docs/video/Giulia-IT.srt">sottotitoli</a><br>
  <sub>Seguiamo Giulia, responsabile di un progetto: dal Wizard alla decisione, con dati dimostrativi.</sub>
</p>

> **Buono a sapersi.** È un progetto aperto, in continuo sviluppo, non un prodotto in vendita. I testi normativi e gli inquadramenti proposti sono **informativi**: non sono consulenza legale. Prima di usarla con dati reali leggi la sezione [Sicurezza](#sicurezza-a-che-punto-siamo).

---

## Per chi è

- Chi in un'azienda o in un ente si occupa di **governo dell'AI** (CAIO, compliance, DPO, sicurezza, acquisti, risorse umane, audit) e vuole vedere come si possono tradurre gli obblighi in attività concrete.
- Chi sviluppa e vuole un esempio di applicazione **multi-organizzazione** con separazione dei compiti imposta dal server, registro non riscrivibile e un assistente basato su un modello linguistico tenuto «al guinzaglio».

## Che cosa fa oggi

Funzioni presenti nel codice e provate con i dati dimostrativi:

- **Wizard AI Act**: racconto libero (anche dettato a voce, dove il browser lo consente), domande brevi una alla volta, proposta di inquadramento con i motivi e i documenti che servono. Le regole sono versionate; l'assistente basato sul modello linguistico propone ma non decide, e senza chiave del modello il Wizard continua in forma guidata. La proposta passa dall'esame di Compliance.
- **Registro degli impieghi AI** con scheda per impiego, mappa del portafoglio per rischio, obblighi calcolati da un catalogo di requisiti per ruolo e categoria.
- **Rischio, controlli e documentazione**: catena requisito → controllo → evidenza → decisione, con caricamento delle evidenze.
- **Le mie attività**: ognuno vede che cosa deve fare, entro quando e perché; decisioni con condizioni («gate») verificate dal server.
- **Incidenti e azioni correttive**: segnalazione, gravità, contenimento, comunicazioni dovute con le scadenze, registro unico delle azioni con verifica da parte di un'altra persona.
- **Fornitori**: verifiche, contratti, livelli di servizio misurati anche dall'organizzazione, contestazioni, rinnovi.
- **Sorveglianza umana**: punti di decisione in cui una persona deve esaminare davvero il risultato, con segnali di convalida solo formale.
- **Verifiche indipendenti**: piano, incarichi, rilievi, controllo dell'indipendenza di chi verifica.
- **Relazione al vertice** generata dai registri, con le decisioni richieste.
- **Persone e competenze**: qualificazioni con prova e scadenza; dati aggregati mostrati solo sopra una soglia minima di persone.
- **Usi non autorizzati**: segnalazione, anche anonima, e gestione dei casi.
- **Presidi attivabili** uno alla volta per organizzazione; **storia dell'organizzazione** in sola aggiunta, con catena di impronte verificabile.
- **Accesso**: e-mail e password, secondo fattore (TOTP), sessioni lato server, inviti, reimpostazione, amministrazione degli utenti e dei ruoli con effetto immediato; la conferma di una seconda persona è un'opzione, spenta in partenza.
- **Sicurezza degli accessi**: elenco in parole degli eventi di accesso e di amministrazione, per chi ne risponde.
- **Interfaccia in italiano e in inglese** (alcuni testi generati dal server sono ancora in italiano). Il selettore IT/EN sta nel fondo del menu e nella pagina di accesso.

Funzioni più recenti, presenti in forma essenziale e provate meno a fondo (vedi `docs/sicurezza/`):

- **Iniziative e valore**: costi, benefici attesi e misurati, con valore di partenza obbligatorio.
- **Confronto** fra gruppi di impieghi dell'organizzazione, con valori nascosti sotto una soglia minima.
- **Cultura e adesione** ed **esperienze d'uso** raccontate dalle persone, pubblicate senza autore.
- **Collegamenti con la chat aziendale** per gli avvisi, con approvazione di una seconda persona. L'invio vero non è stato provato.
- **Notifiche per e-mail**: spente finché non si configura un server di posta. L'invio vero non è stato provato.
- **Predisposizione post-quantistica** del registro (vedi `docs/sicurezza/08-crittografia-e-post-quantum.md`). Non affermiamo che sia a prova di computer quantistico.

## In arrivo (non c'è ancora)

- Accesso aziendale con **SSO** (oggi c'è solo il punto d'aggancio nel codice).
- **Impronta ambientale**: progettata, non realizzata.
- Un **test di sicurezza esterno e indipendente** (vedi sotto).

---

## Provarla in locale

### Prerequisiti

- **Node.js 24.7 o successivo** (il backend lo richiede in `backend/package.json`) e npm.
- **Docker** (con Docker Compose) per il database PostgreSQL 16.
- Facoltativo: una chiave per l'API di Anthropic, solo se si vuole l'assistente del Wizard. Senza chiave il Wizard funziona in forma guidata.

### Installazione con Docker e primo account (senza conoscere il codice)

```bash
node scripts/setup-env.mjs                        # crea .env con chiavi casuali (non sovrascrive mai)
docker compose up -d --build                      # database + migrazioni + server + pagine web su http://localhost:8480
docker compose run --rm admin npm run setup       # organizzazione nuova e il suo amministratore del sistema
```

Chi installa diventa l'**amministratore del sistema** (nell'applicazione il ruolo si chiama «Amministratore degli
accessi»: gestisce persone e accessi, non prende decisioni di governo). Il comando chiede solo organizzazione, nome,
e-mail e una stima degli impieghi di AI; il CAIO e gli altri ruoli si creano dopo, dall'applicazione. Guida passo passo, dai prerequisiti all'organizzazione operativa (seconda persona, ruoli, presidi), con copia di
sicurezza, aggiornamento e recupero dell'amministratore: [`docs/installazione.md`](docs/installazione.md). Vale quanto
detto in «Sicurezza» più sotto: il progetto non è verificato per dati reali. La costruzione delle immagini e la prova su
una macchina pulita sono ancora da fare.

### Modo più rapido: solo il frontend con i dati finti (nessun database)

```bash
cd frontend
npm ci
cp .env.example .env.mock          # PowerShell: Copy-Item .env.example .env.mock
npm run dev:mock                   # http://localhost:5173
```

Tutte le chiamate all'API sono servite nel browser da dati inventati (cartella `frontend/src/mocks`). Si entra scegliendo un utente dimostrativo, oppure con la password dimostrativa `Accesso-Demo-2026`.

### Applicazione completa (backend + database + frontend)

Dalla cartella `backend/`:

```bash
npm ci
cp .env.example .env               # PowerShell: Copy-Item .env.example .env
npm run db:up                      # PostgreSQL 16 in Docker su 127.0.0.1:5433
npm run db:seed                    # AZZERA il database di sviluppo, applica le migrazioni e carica i dati dimostrativi
npm run db:seed:oversight          # dati dimostrativi della sorveglianza umana
npm run db:seed:assurance          # dati dimostrativi delle verifiche indipendenti
npm run dev                        # API su http://127.0.0.1:3000
```

In un secondo terminale, dalla cartella `frontend/`:

```bash
npm ci
npm run dev                        # http://localhost:5173 (inoltra /api al backend sulla porta 3000)
```

Note:

- Il file `.env` di esempio contiene **solo credenziali di sviluppo** (`agh_app_dev`, `agh_owner_dev`) valide per il database locale in Docker. Non vanno mai usate altrove.
- I dati dimostrativi riguardano due organizzazioni inventate (Alfa S.p.A. e Beta S.r.l.). Persone e indirizzi e-mail sono fittizi (dominio `.example`). La password comune degli utenti dimostrativi è `Accesso-Demo-2026`; per alcuni ruoli il secondo fattore si attiva al primo accesso.
- Il seed è costruito sul 30 novembre 2026: per rivedere esattamente le stesse scadenze impostare `REFERENCE_DATE=2026-11-30` nel `.env`.
- L'assistente del Wizard si accende dall'area amministrativa della piattaforma (Amministrazione › Assistente del Wizard: la chiave resta cifrata sul server). In alternativa, `ANTHROPIC_API_KEY=...` **solo nel proprio** `backend/.env` (mai in un file pubblicato). Il backend ha tetti di spesa per sessione e per giorno (`WIZARD_AI_MAX_*`).
- Se il volume Docker esisteva già prima dello script `backend/docker/initdb/01-roles.sql`: `docker compose down -v` e poi `npm run db:up`.
- Tutti i dettagli (variabili, produzione, proxy, recupero dell'amministratore): [`backend/README.md`](backend/README.md) e [`frontend/README.md`](frontend/README.md).

### Senza modalità dimostrativa

La modalità con gli utenti dimostrativi vale solo in sviluppo. Con `NODE_ENV` diverso da `development`/`test` il server si comporta da produzione: modalità dimostrativa spenta, cookie sicuri, chiave `AUTH_MFA_ENCRYPTION_KEY` obbligatoria e controllo dei limiti di tutti i parametri all'avvio. Un'organizzazione nuova e vuota con il suo primo amministratore si crea con `npm run setup` (da `backend/`, vedi [`docs/installazione.md`](docs/installazione.md)); `npm run auth:create-admin` resta la via di recupero dell'amministratore (vedi `backend/README.md`).

---

## Eseguire i test

| Dove | Comando | Che cosa serve |
|---|---|---|
| `backend/` | `npm test` | database Docker avviato; azzera e ripopola il database `agh_test` |
| `backend/` | `npx vitest run --config vitest.mvp3.config.ts` | test della parte «persone e competenze», su un database proprio |
| `backend/` | `npm run typecheck` | — |
| `frontend/` | `npm test` | niente: usa i dati finti |
| `tests/` | `npm test` | suite «a scatola nera» contro un'istanza del backend in esecuzione |

La suite in `tests/` si esegue contro un'**istanza dedicata** (porta 3100, database separato), non contro quella di sviluppo: lo script `tests/scripts/sec-env.ps1` (PowerShell) la prepara, e i test del Wizard con il modello usano un modello finto locale. Istruzioni complete in [`tests/README.md`](tests/README.md).

Il banco di prova del Wizard (`wizard-eval/`) è descritto in [`wizard-eval/README.md`](wizard-eval/README.md). Attenzione: alcuni suoi comandi chiamano il modello vero e hanno un costo.

---

## Struttura delle cartelle

```
backend/        API REST (Node, TypeScript, Fastify 5, PostgreSQL 16 con Row-Level Security, Drizzle ORM, zod)
  drizzle/        migrazioni SQL
  src/            codice: regole di dominio, workflow, Wizard, presidi, accesso
  test/           test del backend (Vitest) · test-mvp3/ test della parte persone
frontend/       applicazione web (React 19, Vite, TanStack Query); src/mocks = dati finti per la modalità dimostrativa
tests/          suite di sicurezza e di contratto «a scatola nera» contro l'API
wizard-eval/    banco di prova indipendente delle regole e dell'assistente del Wizard
website/        sito di presentazione statico (una pagina, nessuna build)
docs/
  analisi/        progetto funzionale; tassonomia.json è il catalogo dei requisiti letto dal backend
  contratto-api*.md  contratti delle API · backend/openapi.yaml specifica OpenAPI
  sicurezza/      modello delle minacce, requisiti, strategia di test, verifiche interne OWASP, mandato per il test esterno
  manuale/        manuale d'uso illustrato, in PDF (italiano e inglese); la versione web è in website/manuale/ e website/en/manual/
  design/         prototipi statici delle schermate
```

---

## Sicurezza: a che punto siamo

- Il progetto ha avuto **un ciclo interno di verifica** ispirato a OWASP: modello delle minacce, requisiti, test automatici di sicurezza e più giri di verifica fatti da un agente AI con accesso al codice e a un'istanza di prova con dati finti. Tutto è documentato in [`docs/sicurezza/`](docs/sicurezza/).
- **Non è stato fatto un test di sicurezza esterno e indipendente.** Il mandato per farlo è pronto in [`docs/sicurezza/07-mandato-pentest-esterno.md`](docs/sicurezza/07-mandato-pentest-esterno.md).
- **Non usare la piattaforma in produzione o con dati reali** senza una propria verifica di sicurezza, una propria configurazione di produzione e una propria valutazione legale.
- Per segnalare una vulnerabilità: [`SECURITY.md`](SECURITY.md).

### Che cosa protegge e che cosa non protegge la modalità predefinita

> La sicurezza è controllata a ogni versione con prove interne documentate (cartella `docs/sicurezza`); una verifica esterna indipendente non è ancora stata fatta. Prima di usarla con dati reali fai la tua verifica di sicurezza, la tua configurazione e una valutazione legale, come per ogni software aperto.

Ogni organizzazione ha un'opzione, il **governo rigoroso degli accessi**, che all'inizio è **spenta**. Con l'opzione spenta, chi è **amministratore degli accessi** gestisce persone e ruoli da solo e con effetto immediato, come in un'applicazione comune. È una scelta pensata per partire in fretta; si può irrigidire quando l'organizzazione è pronta.

**Protegge sempre, anche con l'opzione spenta:**

- chi non è amministratore degli accessi non crea persone, non cambia ruoli né accessi e non tocca l'opzione;
- nessuno agisce sul proprio account (ruolo, amministrazione, secondo fattore, disattivazione, riattivazione);
- un'organizzazione non vede e non tocca le persone di un'altra;
- chi chiede una decisione di governo non la approva da sé;
- secondo fattore obbligatorio per gli amministratori e nuova autenticazione per gli atti più delicati;
- ogni atto finisce nel registro a catena di impronte, con l'autore e la dicitura «con effetto immediato (governo rigoroso degli accessi spento)». Le nomine ai ruoli di governo e le disattivazioni di chi governa avvisano, con avviso urgente, vertice, CAIO, Compliance, auditor e amministratori; la piattaforma segnala anche le decisioni prese da chi ha il ruolo da poco e i cambi di ruolo avanti e indietro.

**Che cosa resta possibile con l'opzione spenta (rischio residuo):** un amministratore degli accessi che volesse abusare del proprio potere potrebbe, da solo, creare persone di comodo con ruoli di governo, farsi approvare da loro le decisioni che richiedono una seconda persona, assegnarsi ruoli, e togliere di mezzo persone vere. Tutto questo **resta nel registro e non si cancella**, e gli avvisi arrivano a chi governa; ma non è impedito in anticipo. Chi ha le credenziali del database sta comunque al di sopra di entrambe le modalità: non può più spegnere le difese senza lasciare traccia, ma può far comparire un atto a nome di un'altra persona.

**Che cosa fare:** chi ha bisogno che nessuna persona da sola possa assegnare poteri di governo deve **accendere il governo rigoroso** non appena l'organizzazione ha almeno due persone di fiducia, e far leggere il registro a intervalli regolari a una persona che non amministra gli accessi. Il dettaglio, con le prove, è in [`docs/sicurezza/06-verifica-owasp.md`](docs/sicurezza/06-verifica-owasp.md).

## Avvertenze

- La piattaforma **aiuta a governare e documentare** l'uso dell'AI: non certifica la conformità e non sostituisce il giudizio delle persone responsabili né il parere di un legale.
- I riferimenti normativi (AI Act, GDPR e altri) sono riportati a scopo informativo, possono essere incompleti o superati e vanno **verificati con un legale**.
- Nomi di organizzazioni, persone, fornitori e casi nei dati dimostrativi servono solo a mostrare il funzionamento. Le valutazioni, gli incidenti e gli esiti che vi compaiono sono inventati e non descrivono aziende o prodotti reali.

## Licenza

[Apache License 2.0](LICENSE). Puoi usarla, modificarla e ridistribuirla, anche in un'organizzazione, alle condizioni della licenza. Copyright 2026 Fabio Scialanga (vedi [`NOTICE`](NOTICE)).

## Autore e contatti

**Fabio Scialanga** · [github.com/fabioscialanga](https://github.com/fabioscialanga)

Contributi e segnalazioni: [`CONTRIBUTING.md`](CONTRIBUTING.md).
