# Contratto API — Rischio e conformità, Controlli ed evidenze, Documentazione (bozza rischio-0.1.0)

Stato: **bozza del frontend**, da confermare con chi mantiene il backend. Nessuna rotta di questo documento è
ancora servita dal backend né dal mock: oggi le tre viste funzionano **sul backend vero** componendo lato client le
API che esistono già. Questa bozza descrive l'aggregazione che servirà quando il portafoglio crescerà.

## 1. Come funzionano oggi (nessuna rotta nuova)

| Vista | Rotte usate (tutte esistenti, sola lettura) |
|---|---|
| Rischio e conformità (`/rischio`) | `GET /systems`, `GET /systems/:id/compliance-chain` per ogni impiego nel perimetro, `GET /tasks?filter=todo` |
| Controlli ed evidenze (`/controlli`) | come sopra |
| Documentazione (`/documentazione`) | come sopra, più `GET /systems/:id/controls` (tipo di documento atteso, `evidenceKind`) e `GET /evidence/:id/file` per scaricare |
| Caricamento dalla riga (tutte e tre) | `POST /systems/:id/evidence` con il `controlId` della riga: la stessa finestra e la stessa rotta della scheda dell'impiego |

Perimetro calcolato nel frontend (`frontend/src/api/compliance.ts`, `scopeFor`):

- **board**: solo il riepilogo che `GET /systems` già porta (`compliance`), nessuna catena letta; `/controlli` e
  `/documentazione` non sono nel menu e, aperte da indirizzo, rimandano al quadro d'insieme;
- **system_owner**: solo gli impieghi con `ownerId` uguale al proprio;
- tutti gli altri ruoli: gli impieghi dell'organizzazione (come `GET /systems`);
- impieghi dismessi (`retired`) esclusi.

Se una catena non si legge, la vista resta usabile: dice quali impieghi mancano e per quelli usa il riepilogo del
registro. Il costo è 1 + N richieste (2N per la Documentazione) a ogni apertura, con la stessa cache della scheda
dell'impiego: ragionevole fino ad alcune decine di impieghi.

## 2. Che cosa servirà al backend

### 2.1 `GET /compliance/overview`

Un'unica risposta per tutto il perimetro dell'utente, con gli stessi stati della catena (`complete`, `in_review`,
`broken`, `not_due`) già calcolati da `computeChains`.

```json
{
  "referenceDate": "2026-12-06",
  "catalogVersion": "2026.11-1",
  "rulesVersion": "1.0.0",
  "scope": "all | owned | summary",
  "groups": [
    { "key": "high_risk", "systems": 2, "systemsWithUncovered": 0,
      "counts": { "total": 49, "satisfied": 31, "inProgress": 1, "uncovered": 0, "toClarify": 0, "notDue": 17 } }
  ],
  "systems": [
    { "id": "…", "code": "014", "name": "SmartHub Assist", "aiActCategory": "transparency_only", "aiActClassStatus": "proposed",
      "lifecycleStatus": "onboarding", "ownerId": "…", "ownerName": "…",
      "counts": { "…": 0 }, "nextDeadlines": [{ "date": "2027-08-02", "kind": "law|gap|expiry", "reference": "…", "title": "…" }] }
  ],
  "gaps": [
    { "systemId": "…", "requirementCode": "GDPR-35", "reference": "…", "title": "…",
      "kind": "undetermined|no_control|no_evidence|rejected|expired", "severity": 47,
      "nextStep": "…", "assigneeId": "…", "assigneeName": "…", "dueDate": null }
  ]
}
```

- `scope = summary` (board): solo `groups`, senza `systems` né `gaps` (lettura L\* della matrice doc 06 §3).
- `scope = owned` (system_owner): solo i propri impieghi.
- Nessun dato di altre organizzazioni (filtro di tenant nello strato dati, SEC-01).

### 2.2 `GET /evidence/overview`

Gli anelli fermi della catena su tutti gli impieghi: `items[]` con `issue` (`no_evidence`, `expired`, `expiring`,
`awaiting`, `no_control`), `systemId`, requisito, controllo, evidenza, decisione e **`assigneeId`** (oggi il frontend
ha solo i nomi: `control.ownerName`, `decision.approverName`), più `people[]` con i conteggi per persona.

### 2.3 `GET /documents/required`

Per impiego, i documenti attesi dai controlli degli obblighi applicabili (`evidenceKind`), con stato
(`missing`, `old`, `review`, `present`, `later`), chi li produce (`assigneeId`) e l'evidenza corrente. In più, in
sola lettura, i documenti degli altri presidi collegati all'impiego (contratti e DPA dei fornitori, rapporti delle
verifiche, analisi degli incidenti) che oggi il frontend indica solo con un rimando alla pagina del presidio.

## 3. Decisioni da confermare

| # | Decisione | Proposta del frontend |
|---|---|---|
| R1 | Il responsabile vede nelle viste trasversali solo i propri impieghi, anche se `GET /systems` gli mostra tutto il registro | Sì: le viste servono a dire «che cosa tocca a te» |
| R2 | Il board ha solo i numeri per livello AI Act, senza nomi di impiego né documenti | Sì (doc 06 §3, L\*) |
| R3 | «Allegato III, non alto rischio» si raggruppa con il rischio minimo | Sì, con l'etichetta della categoria visibile sull'impiego |
| R4 | Gravità di uno scoperto: livello AI Act × 10 + stato dell'impiego × 2 + fonte di legge (AI Act 3, GDPR 2) + termine passato 4 | Da validare con Compliance; il server dovrebbe calcolarla per avere un ordine unico |
| R5 | «Scadenze vicine» = entrate in vigore entro 12 mesi; prove «in scadenza» entro 30 giorni (come `EXPIRING_WINDOW_DAYS`) | Sì |
| R6 | Le catene portano nomi e non identificativi delle persone: «Da fare per te» confronta il nome | Il backend aggiunga `ownerId` al controllo e `approverId` alla decisione (additivo) |
| R7 | Documentazione: un documento per controllo; famiglie (documentazione tecnica, valutazioni, registri, contratti, informative, formazione) dal codice `EVT-…` | Il catalogo esponga la famiglia e il nome leggibile del tipo di documento |
| R8 | Riferimenti normativi mostrati con l'avviso «da verificare con un legale» | Sì, finché `verificationStatus` del requisito non è `verified` da un legale |
| R9 | Gli obblighi di base (`GOV_BASELINE`: BASE-1, BASE-2, BASE-3) avevano nel catalogo un `reference` che rimandava a documenti interni di progetto, non a una norma | Le viste nuove non lo mostrano (scrivono «regola di base del governo dell’AI»). Il catalogo del backend lo sostituisca con un testo per l'utente; oggi la scheda dell'impiego («Obblighi e prove») lo mostra ancora |
| R10 | «Che cos’è e che cosa deve contenere» per ogni tipo di documento: testi scritti nel frontend (`features/risk/docGuide.ts`) | Il catalogo esponga per ogni `EVT-…` nome, scopo, contenuti minimi e validità predefinita, così i testi sono unici e versionati |
| R11 | Sollecitare chi deve produrre un documento | Non esiste oggi alcun meccanismo: le viste dicono «scrivi direttamente a …». Se serve, una rotta `POST /controls/:id/reminders` con notifica |

## 4. Degradazione

Finché il backend non serve queste rotte il frontend non le chiama: non serve dichiarare una `feature` in
`GET /modules`. Quando arriveranno, il frontend le userà se dichiarate (`features: ["compliance_overview"]` nel presidio
`classification`), altrimenti continuerà a comporre lato client.
