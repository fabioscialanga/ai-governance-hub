# Stato della sicurezza di MVP 1

1 dicembre 2026 · per il proprietario del prodotto · versione finale dopo nove giri di verifica

## In una frase

La piattaforma e il Wizard a regole sono **pronti per essere mostrati in demo** con dati inventati. **Non sono ancora pronti per un pilota con dati reali**: mancano soprattutto login vero, gestione dei segreti, accesso per ruolo e protezioni dell'infrastruttura, cioè lavoro di messa in esercizio più che difetti del prodotto.

## Che cosa è protetto e provato

Nove giri di verifica. Ogni volta gli sviluppatori hanno corretto, e noi abbiamo provato di nuovo ad aggirare le correzioni. Ogni protezione qui sotto è coperta da una **suite automatica di 350 test**, eseguita più volte in ordini diversi su un ambiente separato da quello che usate voi. Lungo il percorso sono state analizzate oltre cento minacce, e decine di punti deboli concreti sono stati trovati e chiusi.

- **Separazione tra organizzazioni.** Nessuno vede o modifica i dati di un'altra organizzazione, nemmeno conoscendo gli identificativi. Il controllo è doppio, nell'applicazione e nel database.
- **Approvazioni vere.**
  - Un documento vale solo se lo approva una persona diversa da chi l'ha caricato, e non è scaduto.
  - Chi prepara una valutazione non la approva.
  - Un passo non si sblocca se mancano le condizioni.
- **Chi è controllato non si abbassa gli obblighi da solo.** Ogni dichiarazione che toglierebbe obblighi aspetta la conferma di un'altra persona; nel frattempo gli obblighi restano. Abbiamo provato a spezzarla, combinarla, mandarla in contemporanea o al momento della creazione: regge.
- **Wizard:**
  - il racconto lo leggono solo chi l'ha scritto, Compliance, il CAIO e (in sola lettura) l'auditor;
  - chi compila non esamina;
  - per confermare bisogna aver letto quella versione del racconto, e per gli esiti bassi o delicati bisogna citarne una frase;
  - un esito confermato non si abbassa senza un nuovo esame;
  - i cambiamenti dopo un rimando sono evidenziati;
  - un possibile uso vietato ferma tutto e non si cancella.
- **Registro delle decisioni.** Ogni decisione, approvazione, lettura e modifica importante resta registrata e non si può cambiare. L'auditor ha un campione degli esami con citazioni, letture e tempi.
- **Presidi e sperimentazioni.** Per spegnere un presidio di controllo servono due persone, e i lavori aperti non spariscono. Le sperimentazioni durano al massimo 180 giorni dall'avvio, e alla scadenza l'uso viene sospeso.
- **Robustezza.** Accesso "demo" impossibile in produzione, limite al numero di richieste, errori senza dettagli tecnici, log senza dati inseriti, banca delle domande protetta da impronta, nessuna vulnerabilità nota nelle librerie, specifica dell'API valida.

## I limiti che restano per costruzione, e come si controllano

| Limite | Perché resta | Come si controlla |
|---|---|---|
| **Chi dichiara il falso** | Il Wizard senza modello non legge il racconto: chi descrive come innocuo un progetto che riguarda persone ottiene un esito basso. | Compliance deve leggere il racconto e citarne una frase. L'auditor campiona gli esiti bassi (`/wizard/audit/reviews?low=true`): vede la citazione e i minuti impiegati. |
| **Lettura di comodo** | Una citazione prova che il racconto è stato aperto, non che è stato capito: bastano tre parole in fila, anche una frase messa apposta dall'autore. | Campionamento dell'auditor; attenzione agli esami chiusi in pochi minuti e alle citazioni del tipo «Compliance ha verificato tutto». |
| **Due persone d'accordo** | Ogni doppio controllo cede se le due persone si accordano. | Il registro non modificabile e il campione dell'auditor. |
| **Consultazioni dell'auditor non registrate** | Oggi l'auditor può leggere i racconti senza che resti traccia di chi ha letto che cosa. | Da correggere prima del pilota (piccolo intervento). |

## Prima di un pilota con dati reali, in ordine

1. **Login vero** (SSO con autenticazione a più fattori) al posto dell'utente scelto da menu.
2. **Segreti fuori dal progetto.** La chiave del fornitore di AI va in un gestore di segreti, e va cambiata se il file è mai stato copiato.
3. **Accesso per ruolo dentro l'organizzazione.** Oggi ogni ruolo legge tutte le attività e scarica tutti i documenti (anche DPIA); racconti e documenti riservati vanno limitati a chi ne ha bisogno.
4. **Infrastruttura.** Connessioni cifrate; database, documenti e backup cifrati; backup con prova di ripristino; archivio dei documenti non raggiungibile da fuori; antivirus sui file caricati.
5. **Regole sui dati.** Tempi di conservazione per documenti e racconti; accordi con i fornitori su dove e come trattano i dati; nessun dato del cliente usato per addestrare modelli.
6. **Traccia delle consultazioni dell'auditor** e campionamento periodico degli esiti bassi come procedura.
7. **Controlli continui.** Suite di sicurezza e controllo delle librerie a ogni rilascio, su un ambiente dedicato.
8. **Quando il Wizard userà un modello linguistico:** i requisiti già scritti (difesa dalle istruzioni nascoste nei documenti, oscuramento dei dati personali, limiti di spesa), prima di qualsiasi dato reale.

## Decisioni che spettano a lei

- **Il Wizard deve essere l'unica via per registrare un progetto?** Oggi un impiego si può ancora creare a mano: c'è il doppio controllo, ma non il racconto né il suo esame.
- **Le soglie scelte dagli sviluppatori, che può rivedere:**
  - la citazione obbligatoria per ogni esito sotto «alto rischio» (oggi sì);
  - la lunghezza minima della citazione (3 parole, 15 caratteri);
  - le risposte alle domande guida (una frase);
  - il nuovo esame obbligatorio per abbassare un esito già confermato (oggi sì);
  - la durata massima di una sperimentazione (180 giorni);
  - la scadenza delle sessioni lasciate a metà (30 giorni);
  - il numero massimo di sessioni aperte per persona (20).
- **Quanto spesso l'auditor deve campionare gli esami**, e quanti per volta.

## Dove trovare i dettagli

`01-threat-model.md` (minacce e prove, sezioni 9–16), `02-requisiti-sicurezza.md` (requisiti e stato, sezioni M–T), `03-strategia-test.md` (come si eseguono i test), `tests/README.md` (comandi).
