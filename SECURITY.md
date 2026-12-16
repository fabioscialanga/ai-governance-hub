**Italiano** · [English](SECURITY.en.md)

# Sicurezza

## Stato del progetto

AI Governance Hub è un **prototipo** pubblicato a scopo dimostrativo. Ha avuto un ciclo interno di verifica (documentato in [`docs/sicurezza/`](docs/sicurezza/)), ma **nessun test di sicurezza esterno e indipendente**. L'esito di ogni giro di verifica è in [`docs/sicurezza/06-verifica-owasp.md`](docs/sicurezza/06-verifica-owasp.md).

Non c'è un'installazione pubblica gestita dall'autore: chi installa la piattaforma è responsabile della propria configurazione, della propria verifica e dei dati che vi inserisce. **Non usarla in produzione con dati reali senza una propria verifica.**

## Come segnalare una vulnerabilità

- Usa la **segnalazione privata delle vulnerabilità** del repository su GitHub (scheda «Security» → «Report a vulnerability»). Non aprire una segnalazione pubblica per un difetto di sicurezza.
- **Non aprire una segnalazione pubblica** per una vulnerabilità non ancora corretta.
- Indica: versione o data del codice, componente (backend, frontend, database, Wizard), passi per riprodurre, effetto osservato e, se possibile, una proposta di correzione.
- Usa solo installazioni tue, con i dati dimostrativi. Non provare attacchi su installazioni di altri.

Il progetto è mantenuto da una persona, nel tempo libero: la risposta arriva appena possibile, senza tempi garantiti. Chi segnala in buona fede sarà ringraziato nelle note della correzione, se lo desidera.

## Che cosa è coperto

Rientrano nelle segnalazioni utili:

- **API del backend** (`/api/v1`): accesso, secondo fattore, sessioni, protezione CSRF, limitazione dei tentativi, inviti e reimpostazione della password;
- **separazione tra organizzazioni** (Row-Level Security di PostgreSQL) e **separazione dei compiti** (chi esegue non verifica, chi risponde di un impiego non decide sulle proprie riduzioni, e così via);
- **registro degli eventi** in sola aggiunta e catena delle impronte;
- **archivio delle evidenze** (file caricati);
- **Wizard con il modello linguistico**: istruzioni nascoste nei documenti o nel racconto (prompt injection), tetti di spesa, fuoriuscita di dati;
- **frontend**: XSS, intestazioni di sicurezza, contenuti mostrati ad altri utenti.

## Che cosa non è coperto

- Le credenziali **di sviluppo** pubblicate apposta: password dei ruoli del database locale (`agh_app_dev`, `agh_owner_dev`), password degli utenti dimostrativi, segreto TOTP dimostrativo, chiave finta `sk-ant-fake-sec-test` dei test. Servono solo in locale e sono rifiutate dal server in produzione.
- La modalità dimostrativa (`X-Demo-User`), che per costruzione permette di impersonare gli utenti di prova ed è spenta fuori dallo sviluppo.
- Il sito di presentazione statico (`website/`) e i prototipi in `docs/design/`.
- Infrastruttura, proxy, rete e gestione dei segreti di chi installa.

## Documenti di riferimento

- Modello delle minacce: [`docs/sicurezza/01-threat-model.md`](docs/sicurezza/01-threat-model.md)
- Requisiti di sicurezza: [`docs/sicurezza/02-requisiti-sicurezza.md`](docs/sicurezza/02-requisiti-sicurezza.md)
- Strategia di test: [`docs/sicurezza/03-strategia-test.md`](docs/sicurezza/03-strategia-test.md)
- Verifiche interne OWASP: [`docs/sicurezza/06-verifica-owasp.md`](docs/sicurezza/06-verifica-owasp.md)
- **Mandato per il test esterno** (perimetro, ambienti, account di prova, regole): [`docs/sicurezza/07-mandato-pentest-esterno.md`](docs/sicurezza/07-mandato-pentest-esterno.md)
- Indicazioni per la produzione: [`backend/README.md`](backend/README.md) e [`frontend/README.md`](frontend/README.md)
