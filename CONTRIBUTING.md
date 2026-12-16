**Italiano** · [English](CONTRIBUTING.en.md)

# Contribuire

Grazie dell'interesse. AI Governance Hub è un progetto personale mantenuto da una persona: i contributi sono benvenuti, ma la risposta può richiedere tempo.

## Prima di iniziare

- Per una **vulnerabilità** non aprire una segnalazione pubblica: segui [`SECURITY.md`](SECURITY.md).
- Per un difetto o un'idea apri prima una segnalazione (issue) e descrivi il caso: che cosa ti aspettavi, che cosa succede, come riprodurlo con i dati dimostrativi.
- Per modifiche ampie concorda prima l'approccio nella segnalazione.

## Regole del progetto

- **Lingua**: interfaccia, documenti e commenti sono in italiano semplice. Ogni schermata deve dire subito a chi la usa che cosa fare.
- **Le regole stanno nel server**: permessi, separazione dei compiti, calcoli e scadenze si decidono nel backend, mai solo nel frontend.
- **L'assistente propone, le persone decidono**: nessuna modifica può far approvare, confermare o scrivere nel registro al modello linguistico.
- **Niente dati reali**: nei test, negli esempi e nelle segnalazioni usa solo dati inventati (domini `.example`). Mai chiavi, password o file `.env` veri.
- **Niente contenuti di terzi**: non aggiungere testi, modelli, immagini o caratteri copiati da libri, editori o altri prodotti, né materiale con licenza incerta.
- **Riferimenti normativi**: indica sempre la fonte ufficiale (articolo e atto) e ricorda che sono informativi.

## Come proporre una modifica

1. Crea un ramo dal ramo principale.
2. Prepara l'ambiente come nel [`README.md`](README.md).
3. Aggiungi o aggiorna i test del caso che tocchi.
4. Prima di inviare, esegui almeno:
   - `backend/`: `npm run typecheck` e `npm test`
   - `frontend/`: `npm run typecheck` e `npm test`
   - se tocchi permessi, accesso o dati di più organizzazioni: la suite in `tests/` (vedi [`tests/README.md`](tests/README.md))
5. Se cambi l'API, aggiorna il contratto in `docs/contratto-api*.md` e `backend/openapi.yaml`.
6. Apri la richiesta di modifica (pull request) spiegando il perché, non solo il che cosa.

Inviando un contributo accetti che sia distribuito con la stessa licenza del progetto (vedi `LICENSE`, quando sarà presente).

In ogni spazio del progetto vale il [`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md).
