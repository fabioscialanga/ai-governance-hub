# Stato della sicurezza di MVP 2, MVP 3 e del Wizard con il modello

12 dicembre 2026 · per il proprietario del prodotto, per chi farà il penetration test esterno e per il legale · ventunesima riprova (0051: T-219–T-224 chiusi; nuovi T-225 Media, T-226 e T-227 Bassa); ventesima riprova (otto funzioni nuove, migrazioni fino a 0050: T-215–T-218 chiusi; nuovi T-219, T-220, T-221 Media, T-222–T-224 Bassa); diciannovesima riprova, mirata (migrazioni 0037 e 0038, proposta e conferma dei ruoli: T-210 chiuso per il caso del giro 18, T-211–T-213 chiusi, T-214 in parte; nuovi T-215 Alta, T-216 Media, T-217 Media, T-218 Alta); diciottesima riprova (migrazioni 0032–0036, persone, ruoli e inviti: T-209 chiuso, nuovi T-210 Alta, T-211 Media, T-212–T-214 Bassa); diciassettesima riprova, mirata (contratti 0.9.8, audit-0.10.2, migrazione 0031: T-208 chiuso, catena delle impronte, nuovo T-209 Media); sedicesima riprova, ultima interna (contratti 0.9.7, audit-0.10.1: T-206 e T-207 chiusi, nuovo T-208 Bassa; mandato per il test esterno in `07-mandato-pentest-esterno.md`); quindicesima riprova (contratti 0.9.6, audit-0.10.0, decadenza e riassegnazione: T-204 e T-205 chiusi, nuovi T-206 e T-207); quattordicesima riprova (contratti 0.9.5, audit-0.9.0, regola delle parti SoD-RED-1: T-202 e T-203 chiusi, nuovi T-204 e T-205); tredicesima riprova (audit-0.8.0, registro degli atti: T-201 chiuso, nuovi T-202 e T-203); dodicesima riprova (audit-0.7.0, sorv-0.3.3, auth-0.1.8: T-199 e T-200 chiusi, nuovo T-201); undicesima riprova (audit-0.6.0, rimedio strutturale); decima riprova (audit-0.5.0, sorv-0.3.1, auth-0.1.6); nona riprova (sorv-0.3.0, audit-0.4.0); ottava riprova (audit-0.3.0, sorv-0.2.3, auth-0.1.5); settima tornata (sorv-0.2.2, presidio «Verifiche indipendenti» audit-0.2.0); sesta riprova (sorv-0.2.1); quinta tornata (T-173, T-164 frontend, presidio «Sorveglianza umana»); diciannovesimo giro (verifica OWASP dell'accesso vero, `06-verifica-owasp.md`); sotto restano il diciassettesimo giro (tappa 2 di MVP 2, «Fornitori») e il sedicesimo

> **Che cosa è questo documento.** È una verifica interna fatta da un agente AI con accesso al codice (grey box). Non è un penetration test indipendente e non certifica la conformità. **Prima di un pilota con dati reali serve un penetration test fatto da professionisti indipendenti.** Perimetro, utenze di prova e metodo: `03-strategia-test.md` §9. Schede tecniche dei difetti: `01-threat-model.md` §17–23. In fondo c'è l'**elenco unico di ciò che resta aperto** in tutti i giri.

## Ventunesima riprova (12 dicembre 2026): migrazione 0051, contratti 0.23.0

**Giudizio: solido no, per un difetto Medio.** Niente di Alto o Critico.

**Chiusi, verificati dall'esterno:**
- T-219;
- T-220 (test riscritto: prova davvero le due regole);
- T-221 (nei due versi e con una catena a due anelli);
- T-222 (anche in coda con preferenza «niente»);
- T-223 (con un residuo Basso: la decisione accetta ancora l'intestazione dimostrativa);
- T-224.

Il residuo della parte A (`mfa_at`) è chiuso in parte.

**Difetti nuovi:**
- **T-225 (Media), Verifiche:** l'emissione del rapporto di una verifica anticipata nomina verificatore «il primo CAIO» senza le regole delle origini. Se il CAIO è legato a una parte, l'auditor resta bloccata (403) e non ne esce. Era la causa del fallimento «a volte» di `v23` VER-2026-002.
- **T-226 (Bassa), Confronto:** dopo un ritiro approvato, chi l'ha chiesto imposta subito un riferimento bassissimo.
- **T-227 (Bassa), Accesso:** un codice di recupero usato nella riautenticazione basta per confermare una nomina, mentre all'accesso non basta.
- **T-228 (Bassa), Persone:** azzerare il secondo fattore di una persona fa di chi agisce la sua «origine» per 12 mesi. Chi aiuta perde le decisioni sugli impieghi della persona aiutata. Era la causa dei fallimenti «a volte» di `v2` e `v10` nella suite intera.

**Limite di progetto da decidere:** ogni creazione o invito fa di chi agisce un'origine per 12 mesi, anche quando il collegamento parte per e-mail. Se il CAIO crea gli account, diventa parte di quasi tutto.

**Sistemato in `tests/`:**
- niente indirizzo predefinito verso la porta 3000, e test `v00`;
- aiuto unico per le sonde manuali;
- causa vera dell'instabilità di `v21` e `v22`: le variabili dell'istanza restavano nella shell; `sec-env.ps1` ora le rimette com'erano.

## Ventesima riprova, la più ampia (11 dicembre 2026): migrazioni fino a 0050, contratti 0.22.0, otto funzioni nuove

**Giudizio: solido no.** Tutte le funzioni nuove si possono mostrare in una dimostrazione pubblica con dati finti. Per i dati reali è pronto solo il collegamento con la chat, e solo con la modalità dimostrativa spenta.

**Chiusi:** T-215, T-216, T-217, T-218.
- Le origini valgono lungo tutta la catena.
- Le credenziali di chi governa passano per una terza persona, oppure per un'attesa di 72 ore che la persona interessata può annullare.
- Le proposte scadono dopo 14 giorni.
- Chi conferma deve avere il secondo fattore.

**Difetti nuovi:**
- **T-219 (Media), Confronto:** un riferimento approvato si sostituisce senza seconda persona cambiandone il tipo, da obiettivo interno a fonte esterna.
- **T-220 (Media), Iniziative:**
  - chi riscrive definizione e obiettivo di un beneficio ne rileva poi il valore di partenza;
  - un valore già rilevato si sovrascrive.
- **T-221 (Media), Relazione al vertice:** chi ha creato l'account di chi prepara la relazione la rivede (il contratto dice 403).
- **T-222 (Bassa), E-mail:** l'azzeramento del secondo fattore non manda alcun avviso alla persona.
- **T-223 (Bassa), Collegamenti:** con la sola intestazione dimostrativa, senza sessione, si crea un collegamento.
- **T-224 (Bassa), Usi non autorizzati:** codici di seguito fissi e pubblici nel seme.

**Incidente:** quattro sonde manuali sono partite verso il server dell'utente (porta 3000) per una variabile sbagliata. C'è stata una sola scrittura: una segnalazione anonima di prova. Dettagli e rimedio in `06` §0.1.

**Non provato dall'esterno:**
- metà delle vie di de-anonimizzazione di cultura e usi non autorizzati;
- catena e firma della testa;
- funzioni del database chiamabili da `agh_app`.

Elenco in `06` §0.7.

**Prima dei dati veri:**
1. correggere T-219…T-222 e riprovarli;
2. provare le voci di `06` §0.7;
3. il penetration test esterno (`07`, perimetro allargato alle otto funzioni);
4. i punti già elencati sotto: custodia delle credenziali, impronta di testa esportata, revisione legale.

## Diciannovesima riprova, mirata (9 dicembre 2026): contratti 0.10.1, auth-0.1.10, openapi 0.19.0, migrazioni 0037 e 0038 — proposta e conferma dei ruoli

**Giudizio: solido no; il test esterno non può ancora partire.** La conferma di una seconda persona è ben fatta dove è stata montata, ma si aggira da tre lati.

- **Chiusi:**
  - T-210, per il caso del giro 18: chi crea o nomina un CAIO non riceve più il collegamento, serve la conferma di un secondo, chi propone non conferma, corsa conferma/rifiuto con un solo vincitore, nessun collegamento in elenchi, avvisi, registro o errori;
  - T-211: testi delle persone e registro tornano come memorizzati; `0037` non tocca il registro;
  - T-212: l'auditor diventato Compliance non guida più le verifiche;
  - T-213: niente sollecito del verificato all'auditor, niente testo libero;
  - tetto del contatore degli eventi.
- **Chiuso in parte:** T-214. Il cambio di ruolo dal database ora lascia un evento, ma non l'inserimento di una persona già CAIO, e l'autore dell'evento si può falsificare.
- **Difetti nuovi:**
  - **T-218 (Alta):** l'amministratore chiede il collegamento di accesso dell'unica persona che può confermare (il vertice). Nessun altro può confermare, quindi il collegamento torna a lui: ne prende l'account e conferma da sé le proprie nomine.
  - **T-215 (Alta):** l'amministratore parte in causa invita una persona con ruolo ordinario (il collegamento torna a lui) e con quella approva le prove del proprio impiego.
  - **T-216 (Media):** la parte in causa si eredita per un solo anello di nomine.
  - **T-217 (Media):** tolta o disattivata l'unica seconda persona, le nomine dell'amministratore si applicano subito.
- **Scelta dello sviluppatore sull'ultimo vertice o auditor:** corretta (avviso prima, evento e avviso urgente dopo), purché non porti alla modalità «nessuna seconda persona» (T-217).
- **Correzione in `tests/`:** `sec-env.ps1 stop` controlla il processo prima di fermarlo.

**Prima dei dati veri:**
1. correggere T-215…T-218 e riprovarli;
2. il penetration test esterno (`07`, aggiornato con proposte e conferme);
3. la custodia delle credenziali e l'impronta di testa esportata;
4. la revisione legale dei flussi di notifica;
5. una prova con un tenant piccolo vero.

Numeri: vedi `06-verifica-owasp.md` §0.8. **Modello finto:** nessuna chiamata al modello vero.

## Diciottesima riprova (9 dicembre 2026): contratti 0.9.9 e 0.10.0, auth-0.1.9, openapi 0.18.0, migrazioni 0032–0036 — persone, ruoli, inviti, solleciti, testi

**Giudizio: il resto regge, ma la superficie nuova non è all'altezza.** Il cambio di ruolo e l'invito riaprono la porta che sedici giri avevano chiuso: la parte in causa che, di fatto, decide sul proprio impiego. Serve una riprova dopo la correzione di T-210 e T-211, prima del test esterno.

- **T-209 chiuso.** `last_at` non torna indietro, la vecchia funzione di chiusura è negata, la conservazione si legge da un'impostazione che `agh_app` non può cambiare, e gli inserimenti retrodatati sono rifiutati.
- **Difetto nuovo, T-210 (Alta):**
  - L'amministratore che è responsabile di un impiego (parte in causa) crea una persona CAIO e usa lui stesso il collegamento d'invito che riceve nella risposta: imposta password e secondo fattore e accede.
  - Oppure nomina CAIO una persona di comodo.
  - La riduzione della tutela sul suo impiego va a quella persona invece che al vertice, e viene approvata (provato: gravità da S1 a S4).
  - Il vertice non è avvisato: solo gli eventi restano nel registro.
- **Difetto nuovo, T-211 (Media):** il gancio che uniforma i testi in uscita riscrive anche ciò che hanno scritto le persone (titolo e nota di una prova) e le voci del registro (codici tolti, «Board» cambiato anche dentro un nome). Ciò che l'auditor legge non è ciò che è registrato e firmato dalla catena.
- **Difetti nuovi (Bassa):**
  - **T-212:** l'auditor passato a un ruolo operativo resta a capo della verifica in fase di seguito;
  - **T-213:** il responsabile dell'impiego verificato sollecita l'auditor;
  - **T-214:** con le credenziali `agh_app` il ruolo e il flag di amministratore cambiano senza alcun evento.
- **Regge:**
  - invito: 409 identico anche nei tempi; collegamento monouso, casuale, non nei registri, annullato dal reinvito, senza avvelenamento dell'indirizzo;
  - limiti del cambio di ruolo: proprio ruolo, ultimo CAIO, auditor con impieghi, altro tenant, `X-Demo-User`; le sessioni vengono chiuse;
  - sollecito: chi può, i tre limiti, 404 per chi non vede l'attività;
  - elenco degli incidenti: chi è coinvolto vede tutti gli incidenti aperti.

**Prima dei dati veri:**
1. correggere T-210 e T-211 e riprovarli;
2. il penetration test esterno (`07`, aggiornato con persone, ruoli e inviti);
3. la custodia delle credenziali e l'impronta di testa esportata;
4. la revisione legale dei flussi di notifica;
5. una prova con un tenant piccolo vero.

Numeri: vedi `06-verifica-owasp.md` §0.9. **Modello finto:** nessuna chiamata al modello vero.

## Diciassettesima riprova, mirata e breve (8 dicembre 2026): contratti 0.9.8, audit-0.10.2, openapi 0.16.0, migrazione 0031

**Giudizio: «solido» regge; il ciclo interno resta chiuso.** Serve solo una riprova di T-209.

- **T-208 chiuso.**
  - Prova: 43 oggetti anomali di tre tipi in un tenant. Il giro prosegue (`failed: []`, gli effetti veri applicati comunque) e registra 42 fallimenti con un evento ciascuno, avvisando il CAIO (urgente dal terzo giro).
  - L'altro tenant non è toccato; i fallimenti si chiudono da soli dopo la correzione.
  - `GET /jobs/failures` lo leggono solo il CAIO e chi amministra, e solo per il proprio tenant; i messaggi non contengono dati.
- **Catena delle impronte:** regge agli attacchi diretti con le credenziali `agh_app`, cioè modifiche, cancellazioni, svuotamenti, disattivazione del trigger, impronte scelte e àncore scritte a mano. Regge anche agli inserimenti concorrenti (0 buchi). Il proprietario che altera una riga viene rilevato da `audit:verify` (uscita 2).
- **Difetto nuovo, T-209 (Media):**
  - Chi ha le credenziali `agh_app` sposta all'indietro `last_at` degli eventi di sicurezza. Poi la chiusura di segmento «a 31 giorni» cancella eventi di oggi, e la verifica dice «INTEGRA».
  - Correzione di poche righe: `last_at` solo in avanti, e chiusura basata anche su `first_at`.
- **`POST /reductions/reopen`:** regge. Proponente 403 (SoD-RED-3), parte in causa 403, motivazione corta 400; il tetto riparte e l'evento c'è.
- **Test instabili della suite:** erano problemi dei test, non difetti del backend. I due test ora non dipendono più dall'ordine né dall'ambiente.
- **Rischio residuo (Bassa):** nessun limite di durata alle transazioni del database. Una transazione lasciata aperta blocca tutte le scritture del registro di quel tenant (misurati 7,9 s su 8).

**Prima dei dati veri:**
1. correggere T-209;
2. il penetration test esterno (`07`, aggiornato);
3. la custodia delle credenziali e l'esportazione dell'impronta di testa fuori dal sistema;
4. la revisione legale dei flussi di notifica;
5. una prova con un tenant piccolo vero.

Numeri: tre esecuzioni complete con semi diversi, vedi `06-verifica-owasp.md` §0.5.

**Modello finto.** Tutto il giro è stato eseguito con il modello finto, con il contatore verificato prima dei test. Nessuna chiamata è andata al modello vero.

## Sedicesima riprova, ultima interna (8 dicembre 2026): contratti 0.9.7, audit-0.10.1, openapi 0.15.0

**Giudizio: solido. Il ciclo di riprove interne si ferma qui.** Il passo successivo è il penetration test esterno: il mandato è in `07-mandato-pentest-esterno.md`.

- **T-206 chiuso.**
  - Il livello di chi decide è fissato alla nascita e non scende: con il vertice disattivato la riduzione decade.
  - Le altre decisioni passano a un CAIO e tornano alla riattivazione.
  - Una riassegnazione forzata via SQL è respinta alla decisione (SoD-RED-2), e i ruoli non si cambiano (trigger).
- **T-207 chiuso.** `NO_DECIDER` dopo una decadenza; tetto di 3 proposte per oggetto (anche alternando persone e cambiando le dimensioni); un solo avviso accorpato.
- **Giro quotidiano vero:** la rinuncia alla penale e il riesame decadono, e lo stato resta il più protettivo.
- **Difetto nuovo, T-208 (Bassa):** un dato anomalo su un solo oggetto ferma l'intero giro delle scadenze del tenant. Nessuna via dalle API trovata.
- **Debito:** avviso accorpato che, una volta letto, non torna «non letto»; ruoli delle evidenze non allineati; evento d'insistenza senza vertice.

**Prima dei dati veri:**
1. correggere T-208;
2. il penetration test esterno (`07`);
3. la custodia delle credenziali e un registro esterno non modificabile;
4. la revisione legale dei flussi di notifica;
5. una prova con un tenant piccolo vero.

Numeri: suite nera completa su seed pulito **591 passati, 14 saltati (gli attesi), 0 falliti**, su 605 in 40 file; 791 s; log in `tests/.sec-env/full-run-r16.txt`.

**Modello finto.** Tutto il giro è stato eseguito con il modello finto. A ogni avvio il contatore è salito da 0 a 1 con la chiamata di prova, e il server non ha mai avuto connessioni verso l'esterno. Nessuna chiamata è andata al modello vero.

## Quindicesima riprova (8 dicembre 2026): contratti 0.9.6, audit-0.10.0, openapi 0.14.0 — decadenza e riassegnazione

**Esito in breve.** **T-204 e T-205 sono chiusi.**
- Il riesame al terzo rinvio non va più al responsabile dell'impiego.
- Un'esclusione senza decisore decade subito; la comunicazione resta dovuta e si può inviare.
- La decadenza lascia sempre in vigore lo stato più protettivo. L'ho provata anche al giro quotidiano, con la data spostata di 3 giorni: il riesame decade, l'azione torna «da fare» con la stessa scadenza.
- Gli atti protettivi non sono aperti a ruoli sbagliati.

Difetti nuovi:
- **T-206 (Media):** disattivato il vertice, la gravità più bassa chiesta dal CAIO passa a Compliance, un livello inferiore, che la autorizza (200).
- **T-207 (Bassa):** una riduzione che decade si ripropone senza limite; ogni volta parte un avviso urgente a CAIO e vertice.

**Giudizio.** **Non ancora solido**, per un solo difetto medio e circoscritto.
- **Difetti:** T-206, T-207.
- **Rischi residui:** credenziali `agh_app`; trigger 0028; criteri della prova propria scritti dal responsabile; invio della comunicazione dichiarato e non verificabile.
- **Debito tecnico:** etichetta di `wizard/sessions/:id/close`; ciclo del riesame che decade.

Dettagli in `06-verifica-owasp.md` §0.

**Il ciclo di riprove può fermarsi?** Sì, dopo T-206 e T-207 e una riprova mirata. Poi:
1. penetration test esterno;
2. custodia delle credenziali e registro esterno non modificabile;
3. revisione legale dei flussi di notifica;
4. prova con un tenant piccolo vero.

Numeri: `v24` 9 passati e 2 falliti attesi. Suite nera completa su seed pulito: 589 passati, 14 saltati (gli attesi), 2 falliti (`[DIFETTO T-206]`, `[DIFETTO T-207]`), su 605 in 40 file; 801 s; log in `tests/.sec-env/full-run-r15.txt`.

**Modello finto.** Tutto il giro è stato eseguito con il modello finto. A ogni avvio il contatore è salito da 0 a 1 con la chiamata di prova, e il server non ha mai avuto connessioni verso l'esterno. Nessuna chiamata è andata al modello vero.

**Demo con dati finti: sì.**

## Quattordicesima riprova (8 dicembre 2026): contratti 0.9.5, audit-0.9.0, openapi 0.13.0 — regola delle parti

**Esito in breve.** **T-202 e T-203 sono chiusi.** La regola delle parti (SoD-RED-1) regge su tutte le varianti provate:
- chi chiede;
- chi decide senza essere assegnatario;
- la rotta propria e il motore delle attività;
- la collusione incrociata tra due responsabili.

Gli aumenti della tutela restano liberi.

Difetti nuovi:
- **T-204 (Media):** al terzo rinvio di un'azione correttiva, il riesame va al CAIO anche quando è il responsabile dell'impiego dell'incidente. Lui ritira l'azione (200).
- **T-205 (Media):** quando tutti sono parti, l'esclusione di una comunicazione dovuta resta senza assegnatario (messaggio chiaro). Ma blocca sia l'invio sia il ritorno a «dovuta» (409), mentre il termine di legge corre.

**Giudizio.** **Non ancora solido**, ma vicino.
- **Difetti:** T-204, T-205.
- **Rischi residui:** credenziali `agh_app`, compreso il trigger 0028 che non ricontrolla il cambio del responsabile dell'impiego; cambio del responsabile, che richiede una seconda persona.
- **Debito tecnico:** etichette `duty`/`work` scritte a mano; chi approva il rinvio; risultati dei test propri del fornitore; attività di utenti disattivati solo segnalate.

Dettagli in `06-verifica-owasp.md` §0.

Numeri:
- `v24`: 7 passati, 2 falliti attesi.
- Suite nera completa su seed pulito: 587 passati, 14 saltati (gli attesi), 2 falliti (`[DIFETTO T-204]`, `[DIFETTO T-205]`), su 603 in 40 file; 709 s; log in `tests/.sec-env/full-run-r14.txt`.

**Modello finto.** Tutto il giro è stato eseguito con il modello finto. Prima dei test e a ogni riavvio, il contatore del finto è salito da 0 a 1 con la chiamata di prova, e il server non aveva connessioni verso l'esterno. Nessuna chiamata è andata al modello vero.

**Pronta per la rete con dati veri?** Prima servono:
1. la correzione di T-204 e T-205 e una riprova breve;
2. il penetration test esterno;
3. la custodia delle credenziali del database e un registro esterno non modificabile;
4. la revisione legale dei flussi di notifica;
5. una prova con un tenant piccolo vero.

**Demo con dati finti: sì.**

## Tredicesima riprova (8 dicembre 2026): audit-0.8.0, sorv-0.3.4, openapi 0.12.0 — registro degli atti

**Esito in breve.** **T-201 è chiuso.** La regola su chi verifica è una sola, vale in nomina e in esecuzione e si ricalcola all'atto; il motore delle attività non è una via alternativa (409). Ma **dei 28 atti dichiarati scoperti, 5 sono varchi veri**. Ne ho provati 21: i 7 di MVP3 restano da provare.

Difetti nuovi:
- **T-202 (Alta), incidenti:** le decisioni che riducono la tutela le prende il responsabile dell'impiego coinvolto, se è CAIO o Compliance. Il server esclude solo chi chiede. Provato:
  - SmartHub (Franco): gravità da S1 a S4 autorizzata da Franco;
  - comunicazione GDPR art. 33 esclusa con l'approvazione di Franco, e su Supporto Clienti con l'approvazione di Laura;
  - sospensione di SmartHub revocata da Franco da solo, prima dell'analisi delle cause: l'impiego torna attivo.
- **T-203 (Media), evidenze:** il responsabile dell'impiego approva un'evidenza del proprio impiego caricata da un'altra persona.

**Giudizio.** **Non ancora solido.**
- **Difetti:** T-202, T-203.
- **Rischi residui da documentare:** credenziali `agh_app`, compreso il trigger 0027 che non ricontrolla la riga; cambio del responsabile dell'impiego, che però richiede una seconda persona.
- **Debito tecnico:** 23 atti con il controllo presente ma sparso. Priorità in `06-verifica-owasp.md` §0.3.

Dettagli in `06-verifica-owasp.md` §0.0–§0.4.

Il 15° saltato dichiarato dallo sviluppatore è vero: l'ordine dei test è casuale e T-199 e T-201 usano la stessa verifica anticipata. Ora i due test sono indipendenti dall'ordine.

Numeri:
- `v22` + `v23` + `v24`: `v22` + `v23` 58 passati su 58. `v24`: 4 falliti attesi (`[DIFETTO T-202]` ×3, `[DIFETTO T-203]`), 2 controlli passati.
- Suite nera completa: 582 passati, 14 saltati (gli attesi), 4 falliti (`[DIFETTO T-202]` ×3 e `[DIFETTO T-203]`, attesi), su 600 in 40 file; 654 s; log in `tests/.sec-env/full-run-r13.txt` (esecuzione con il modello finto, su seed pulito).

**Errore del verificatore in questo giro.** Per parte del giro l'istanza di prova è partita senza il modello finto. Il backend ha letto `backend/.env` con `dotenv` e ha chiamato il modello reale con la chiave vera, inviando solo racconti sintetici (spesa stimata da qualche USD a una decina). I numeri qui sopra vengono dalla ripetizione con il modello finto. Dettagli e consiglio per `sec-env.ps1` in `06-verifica-owasp.md` §0.6.

**Pronta per la rete con dati veri?** Dopo la correzione di T-202 e T-203, la prova dei 7 atti di MVP3 e il penetration test esterno. **Demo con dati finti: sì.**

## Dodicesima riprova (8 dicembre 2026): audit-0.7.0, sorv-0.3.3, auth-0.1.8

**Esito in breve.** **T-199 e T-200 sono chiusi.**
- **T-199:** il dovere è registrato all'assegnazione (`duty_kind`, immutabile insieme a origine e sistema). La deduzione legge `duty_assignments` e non il titolo. Le modifiche del verificato alla verifica anticipata sono negate (SoD-AUD-10, 403).
  - Provati: titolo, verificatore, rinvio, `dutyKind` nel corpo (400), owner (400) e allarmi ripetuti (una sola verifica per punto).
  - In SQL vengono rifiutate le modifiche a `duty_kind`, origine, sistema, categoria e oggetto del compito, e la scrittura diretta di `duty_assignments`.
- **T-200:** Marco aveva 56 attività. 54 sono passate a Franco, che ha lavorato su una. Alla riattivazione ne sono tornate 55, senza doppioni.
- **Residui del database:**
  - chiusi quelli raggiungibili dall'applicazione;
  - restano aggirabili solo con le credenziali di `agh_app` (rischio residuo accettato, sotto).

Difetto nuovo:
- **T-201 (Media):** chi verifica la verifica anticipata non passa dal punto unico. Sono due varianti:
  - l'auditor nomina come verificatore il verificato;
  - Compliance (Laura, owner del sistema) la chiude come «efficace» senza essere nominata.

  È la sesta porta della stessa famiglia, ma con gravità minore: serve un ruolo di verifica e l'evento resta registrato con il nome.

**Giudizio.** **Quasi solido.** Dei cinque punti mancanti ne sono fatti quattro, più la parte applicativa del quinto. Manca ancora la correzione di T-201. Il limite di `agh_app` non è un difetto: è un rischio residuo da documentare.

Dettagli in `06-verifica-owasp.md` §0.0.

Numeri:
- `v22` + `v23`: 55 passati, 2 falliti, 1 saltato. Falliti: `[DIFETTO T-201]` e `[T-173 riprova]`, quest'ultimo per un artefatto dell'ambiente di prova (variabile di `reset7.ps1` nella stessa sessione). Saltato: TOTP di Laura, transitorio.
- Suite nera completa: 579 passati, 14 saltati (gli attesi), 1 fallito (`[DIFETTO T-201]`, atteso), su 594; 647 s; log in `tests/.sec-env/full-run-r12.txt`.

**Pronta per la rete con dati veri?** Dopo la correzione di T-201 e il penetration test esterno. **Demo con dati finti: sì.**

## Undicesima riprova (8 dicembre 2026): audit-0.6.0, sorv-0.3.2, auth-0.1.7 — rimedio strutturale

**Esito in breve.**
- **Il rimedio è reale dal lato delle assegnazioni:**
  - un solo punto decide;
  - il registro dei campi persona è controllato da un test di scansione, e non ho trovato campi che gli sfuggono;
  - la rete del database rifiuta l'auditor sulle colonne provate.
- **T-196 e T-198 sono chiusi. T-197 è chiuso in parte.**

Difetti nuovi:
- **T-199 (Alta):** la «verifica anticipata» dell'auditor è riconosciuta dal titolo, e il titolo lo cambia il responsabile verificato. Rinominata, la prova che l'auditor carica la esclude per 24 mesi. È la quinta variante della stessa famiglia.
- **T-200 (Bassa):** alla riattivazione restano al sostituto anche le attività mai toccate (49 su 50), se ha lavorato su una sola dello stesso oggetto.

**Giudizio.** Non ancora «solido». Mancano quattro cose:
- una classificazione **immutabile** del dovere;
- una deduzione dei coinvolgimenti coerente con il dovere registrato all'assegnazione;
- test di invarianza «assegna → modifica l'oggetto → agisce»;
- la regola della squadra anche nel database.

Dettagli in `06-verifica-owasp.md` §0.0.

Numeri:
- `v22` + `v23`: 54 passati, 3 falliti (`[DIFETTO T-199]`, `[DIFETTO T-200]` e un fallimento transitorio di `[T-173 riprova]`, poi passato).
- Suite nera completa: 577 passati, 14 saltati (gli attesi), 2 falliti (`[DIFETTO T-199]`, `[DIFETTO T-200]`), su 593; 638 s; log in `tests/.sec-env/full-run-r11.txt`.

**Pronta per la rete con dati veri?** No. **Demo con dati finti: sì.**

## Decima riprova (8 dicembre 2026): audit-0.5.0, sorv-0.3.1, auth-0.1.6

**Esito in breve.**
- **T-192 è chiuso per gli incarichi coperti dalla guardia.** L'auditor non si incarica (400); chi è in squadra non si incarica sull'impiego (409); un incarico ricevuto non esclude più.
- **T-193 è chiuso.** La verifica si sospende e riprende. L'annullamento è motivato e lo decide un CAIO non verificato, altrimenti il vertice. C'è un trigger nel database.
- **T-195 è chiuso.**
- **T-194 è chiuso per la parte dichiarata.**
- **Residui chiusi.**

Difetti nuovi:
- **T-196 (Media):** il verificato nomina l'unica auditor verificatrice di un'azione operativa sul proprio impiego (`verifierId` non passa dalla guardia). Se lei verifica, è esclusa per 24 mesi.
- **T-197 (Bassa):** disattivare e riattivare una persona sposta per sempre quasi tutte le sue attività al CAIO (54 su 55).
- **T-198 (Bassa):** l'auditor mette in squadra un collega a sua insaputa e lo rende non incaricabile.

**Giudizio d'insieme.** Le regole d'indipendenza non sono ancora solide, e la causa è strutturale:
- da quattro giri lo stesso difetto («il verificato decide chi lo può verificare») torna da una porta diversa;
- le regole «chi può fare che cosa su che cosa» sono sparse tra rotte e servizi, e la guardia si chiama a mano.

Il rimedio è un solo punto di decisione, con un registro dei campi persona controllato da un test. Dettagli in `06-verifica-owasp.md` §0.0.

Numeri:
- `v22` + `v23`: 52 passati, 1 fallito (`[DIFETTO T-196]`), 1 saltato.
- Suite nera completa: 574 passati, 15 saltati (i 14 attesi più un salto transitorio: secondo fattore di Laura non accettato, 401), 1 fallito (`[DIFETTO T-196]`), su 590; 671 s.

**Pronta per la rete con dati veri?** No, finché non c'è il rimedio strutturale e T-196 non è corretto. **Demo con dati finti: sì.**

## Nona riprova (7 dicembre 2026): sorv-0.3.0, audit-0.4.0

**Esito in breve.**
- **T-190 è chiuso.** Chi ha progettato non approva in nessun giro: approva il vertice come riserva, oppure il custode può solo rimandare.
- **T-189 è chiuso per il registro.** I coinvolgimenti registrati da altri contano solo con la conferma di una seconda persona. Il verificato non propone. Revoca a due persone, tetto di 10.
- **T-191 è chiuso in parte.** Gli incarichi si chiudono, il CAIO viene avvisato, il giro delle scadenze rimedia.
- **Residui chiusi.**

Restano questi difetti:
- **T-192 (Alta):** il responsabile di un impiego esclude da solo l'unica auditor per 24 mesi incaricandola come revisore della sorveglianza, anche per un istante. I coinvolgimenti dedotti dai dati non passano dal registro a due persone.
- **T-193 (Media):** disattivare e riattivare l'unica auditor annulla per sempre tutte le sue verifiche in corso. L'amministratore qui è il CAIO, responsabile di SmartHub.
- **T-194 (Bassa):** attività ferme su una persona disattivata quando non c'è un sostituto ammesso.
- **T-195 (Bassa):** le approvazioni del vertice di riserva non compaiono in indicatori, dashboard o rapporti.

Numeri:
- `v22` + `v23`: 51 passati e 1 saltato, prima della correzione del test T-192.
- Suite nera completa: 572 passati, 15 saltati (i 14 attesi più un salto dovuto al limite dei tentativi sul secondo fattore), 1 fallito (`[DIFETTO T-192]`).

**Pronta per la rete con dati veri?** No, finché non sono corretti T-192 e T-193. **Demo con dati finti: sì.**

## Ottava riprova (5 dicembre 2026): audit-0.3.0, sorv-0.2.3, auth-0.1.5

**Esito in breve.** Gli otto difetti della settima tornata (T-181 … T-188) sono chiusi: li ho attaccati con varianti del testo, ruoli sbagliati, l'altra organizzazione e 10–20 richieste in parallelo, senza errori 500. Anche la disattivazione degli utenti ora sposta le approvazioni del piano e le verifiche. Ma due correzioni aprono difetti nuovi:
- **T-190 (Alta), Sorveglianza:** il CAIO che ha progettato da solo un punto di categoria A lo rimanda come custode e, al giro successivo, lo approva lui stesso. Il progetto resta il suo, identico. È un aggiramento della regola «chi progetta non approva» (SoD-OVS-2).
- **T-189 (Media), Verifiche:** chi viene verificato (Compliance o CAIO responsabile dell'impiego) registra da solo un coinvolgimento finto dell'auditor sul proprio impiego. La verifica in corso si annulla, e non se ne possono avviare altre.
- **T-191 (Bassa):** un revisore della sorveglianza disattivato resta «attivo» sul punto, senza avvisi.

Residui bassi: quasi-duplicati dei criteri; ricorrenze senza tetto; il vertice non riceve un'attività per le decisioni sui rilievi che gli spettano.

Numeri:
- `v22` + `v23`: 48 passati, 2 falliti (i due difetti nuovi, attesi).
- Suite nera completa: 570 passati, 14 saltati, 2 falliti (gli stessi due).

**Pronta per la rete con dati veri?** No, finché non sono corretti T-190 e T-189. **Demo con dati finti: sì.**

## Settima tornata (5 dicembre 2026): sorv-0.2.2 e presidio «Verifiche indipendenti» (audit-0.2.0)

**Esito in breve: sorveglianza.** T-180 è chiuso. Se l'unico CAIO ha progettato un punto A/D, l'approvazione è sua, ma può solo rimandare.

Chiusi anche i residui:
- tetto di 5 versioni dei dati mensili, anche in parallelo;
- la regola «mai primo e secondo revisore insieme» (SoD-7) è ora nel database;
- tetti di blocco degli account.

Due difetti bassi nuovi:
- **T-181:** dopo il rimando, l'approvazione torna sempre allo stesso CAIO, anche se il progetto lo rifà un altro. È un ciclo senza uscita.
- **T-182:** il controllo di produzione sulla connessione cifrata al database si aggira (indirizzo senza `sslmode`, `ssl=false`, `prefer`, `?host=`).

**Esito in breve: Verifiche indipendenti** (prima verifica). La base regge:
- isolamento tra organizzazioni e canarino assente;
- presidio spento → 409;
- letture per ruolo come da contratto;
- separazione dei compiti su piano, squadra e decisioni;
- bozze riservate alla squadra;
- decisioni concorrenti serializzate;
- file riconosciuti dal contenuto.

Sei difetti nuovi, tre medi, proprio sulle garanzie del presidio:
- **T-183 (Media):** chi dichiara un legame personale o economico con il responsabile risulta comunque «indipendente». Non c'è un modo di registrare i coinvolgimenti, quindi chi tace entra.
- **T-185 (Media):** il CAIO responsabile dell'impiego verificato accetta il rischio sul proprio rilievo.
- **T-186 (Media):** l'esito «ricorrente» chiude il rilievo nei conti e crea un'azione orfana (senza rilievo, senza segno «di legge», senza verificatore).
- **T-184 (Bassa/Media):** il segno «di legge» dei criteri si toglie riscrivendoli, e poi si accetta il rischio su un obbligo di legge.
- **T-187 (Bassa):** scritture parallele sulla stessa verifica superano quota e limiti, e possono dare un errore 500.
- **T-188 (Bassa):** due esiti della non pertinenza inviati insieme passano entrambi; la storia è contraddittoria.

**Pronta per la rete con dati veri?** No, finché non sono corretti T-183, T-185 e T-186: un'organizzazione potrebbe presentare come «verifica indipendente» una verifica che non lo è. **Demo con dati finti: sì.**

Test:
- `v22` + `v23` (ultima esecuzione): 48 test, 40 superati, 7 falliti (i difetti attesi), 1 saltato;
- suite completa: 584 test, 562 superati, 8 falliti (6 difetti attesi e 2 prove dipendenti dall'ordine, poi corrette), 14 saltati, nessuna regressione.

I 53 test saltati dello sviluppatore sono quasi certamente i 38 del Wizard con il modello, eseguiti senza il modello finto, più i 14 che si saltano anche da me.

Dettagli: `06-verifica-owasp.md` §0.

## Sesta riprova (5 dicembre 2026, sorv-0.2.1): correzioni della Sorveglianza umana

**Esito in breve:** i sei difetti della quinta tornata (T-174 … T-179) sono chiusi, verificati attaccando.
- Chi ha contribuito al progetto non verifica né approva.
- Gli incarichi chiusi non si riaprono, nemmeno dal database.
- I dati mensili più vecchi di 24 mesi sono rifiutati.
- I CSV con righe ripetute non importano nulla.
- Il registro dell'impiego non mostra più la storia dei punti a chi non li vede, nemmeno a pagine piccole.
- In produzione l'avvio rifiuta i valori deboli.
- Risolte anche le tre osservazioni: attivazione del presidio con seconda conferma, conferma dell'identità prima di cambiare la policy interna, quota dei documenti.

**Difetto nuovo: T-180 (Bassa).** Se nessuno può approvare (per esempio l'unico CAIO ha contribuito a progettare una decisione di categoria A), l'approvazione resta senza assegnatario e il punto si blocca per sempre. Nessuno può decidere né rimandarlo alla progettazione, e il CAIO legge «Non devi fare nulla per ora».

**Pronta per la rete con dati veri?** Il presidio Sorveglianza non ha più difetti medi o alti aperti. Prima della rete: T-180, intestazioni HTTP del frontend e nuovo build, configurazione di produzione, penetration test esterno. **Demo con dati finti: sì.** Test: `v22` 24 test, 23 superati, 1 fallito (T-180, atteso); suite completa: 560 test, 544 superati, 14 saltati, 2 falliti (T-180, atteso, e un falso positivo della prova T-178, corretto e riverificato), nessuna regressione. Dettagli: `06-verifica-owasp.md` §0.

## Quinta tornata (5 dicembre 2026): T-173, T-164 frontend e presidio «Sorveglianza umana»

**Esito in breve:** T-173 è chiuso: in produzione l'avvio rifiuta tutti i valori deboli provati (coda 1 e 15, attesa 4999 ms, sessioni oltre 24 h, Argon2 8 KiB × 1 ecc.). T-164 è chiuso anche lato codice del frontend: CSP nella pagina senza origini esterne, caratteri ospitati in proprio. Restano da fare al rilascio le intestazioni HTTP sul proxy e un nuovo build (quello in `frontend/dist` è vecchio).

**Sorveglianza umana (sorv-0.2.0), prima verifica.** Le organizzazioni restano separate in tutte e due le direzioni, il presidio spento non lascia uscire dati, i ruoli sono rispettati sulle rotte del presidio, il CSV rifiuta nomi di persone e formule, i documenti sono controllati per contenuto, il CSRF funziona con una sessione vera. Difetti nuovi:
- **T-174 (Media):** la separazione dei compiti guarda solo all'ultima persona che ha salvato il progetto. Chi l'ha davvero progettato può verificarlo o approvarlo (provato: il CAIO ha approvato un controllo di categoria A progettato da lui).
- **T-178 (Media):** il registro dell'impiego mostra la storia dei punti decisionali (nomi dei revisori, allarmi, motivazioni) anche a chi il presidio la nega (Procurement, HR non incaricato, responsabili di altri impieghi).
- **T-175, T-176, T-177, T-179 (Bassa):** stessa persona primo e secondo revisore riaprendo un incarico chiuso; dati mensili per l'anno 1; CSV con 500 righe uguali → 500 versioni; in produzione ancora accettati nessun ruolo con secondo fattore obbligatorio, scadenze lunghissime dei collegamenti, indirizzo pubblico in http.

**Pronta per la rete con dati veri?** L'accesso sì, salvo T-179. **Il presidio Sorveglianza no**, finché T-174 e T-178 non sono corretti. **Demo con dati finti: sì.** Test: `v22` 20 test, 14 superati e 6 falliti (i sei difetti, attesi); suite completa: 556 test, 536 superati, 6 falliti (gli stessi sei), 14 saltati, nessuna regressione. Dettagli: `06-verifica-owasp.md` §0.

## Quarta riprova del diciannovesimo giro (5 dicembre 2026, auth-0.1.4)

**Esito in breve:** T-170, T-171 e T-172 sono chiusi, verificati attaccando e non sul rapporto dello sviluppatore. Una sessione rubata non può più rinnovarsi da sola: «esci da tutti i dispositivi» e il cambio password con secondo fattore ereditano finestra delle azioni forti e scadenza assoluta (provato anche con un'istanza a scadenza di 90 s). Il comando di recupero, eseguito davvero, rifiuta le credenziali applicative e registra chi lo ha usato. Nessuna regressione su v18–v21; suite completa: 536 test, 522 superati, 0 falliti, 14 saltati.

Difetto nuovo: **T-173 (Bassa)**, minimi di produzione ancora troppo bassi o assenti (coda del rallentamento a 1, durata delle sessioni e Argon2 senza minimi/tetti). Aperti in tutto: T-164 parte frontend, T-173; T-166 chiuso con riserva.

**Pronta per la rete con dati veri?** Il backend dell'accesso non ha più difetti medi o alti aperti. Prima della rete restano: parte frontend di T-164, T-173, configurazione di produzione con due amministratori per organizzazione, penetration test esterno con una prova di carico sul rallentamento per indirizzo. **Demo con dati finti: sì.** Dettagli: `06-verifica-owasp.md` §0.

## Terza riprova del diciannovesimo giro (4 dicembre 2026, notte, auth-0.1.3)

**Esito in breve:** dei 16 difetti da T-154 a T-169, 15 sono chiusi; resta aperta solo la parte frontend di T-164. La terza riprova trova:
- **T-170 (Media):** «esci da tutti i dispositivi» rinnova da sé l'autenticazione recente. Una sessione rubata nei 5 minuti dopo l'accesso diventa permanente e fa le azioni forti senza password.
- **T-171 e T-172 (Bassa):** configurazioni che svuotano le protezioni ancora accettate; comando di recupero che funziona con le credenziali applicative.

Chiuso anche il rischio CSRF con `challengeId`. `recordedAt` rispetta le regole di visibilità. Dettagli e pagina per il proprietario: `06-verifica-owasp.md` §0.

**Pronta per la rete con dati veri?** Non ancora. Prima vanno corretti T-170 e la parte frontend di T-164, va fissata la configurazione di produzione con due amministratori per organizzazione e va fatto il penetration test esterno (con una prova di carico sul rallentamento per indirizzo). **Demo con dati finti: sì.**

## Riprova del diciannovesimo giro (4 dicembre 2026, sera, auth-0.1.2)

**Esito in breve: le correzioni reggono; due difetti nuovi di gravità media nati intorno alle correzioni (T-165, T-166) e tre bassi.** Dettagli: `06-verifica-owasp.md` §0. Schede: `01-threat-model.md` §25.5.

| Difetto | Esito |
|---|---|
| T-155, T-156, T-157, T-159, T-160, T-161, T-163 | chiusi |
| T-154 | chiuso con riserva: nessun blocco per indirizzo, ma i posti del rallentamento si saturano (T-166) |
| T-158 | chiuso con riserva: per la password resta la scorciatoia del collegamento per sé (T-165) |
| T-162 | chiuso con riserva: caratteri C1 e tetto superabile in `security_events` (T-168) |
| T-164 | chiuso per le API; il frontend (CSP nel `<meta>`, Google Fonts) resta aperto |
| **nuovi** | T-165 (Media), T-166 (Media), T-167, T-168, T-169 (Bassa) |

Sui due test contestati ha ragione lo sviluppatore: i test sono stati riscritti per verificare il comportamento sicuro. Per T-156: con il cookie di dispositivo il titolare entra, senza cookie resta bloccato e non c'è oracolo. Per T-157: le sessioni si chiudono dopo un'attivazione riuscita.

**Pronta per la rete con dati veri?** Non ancora: prima vanno corretti T-165 e T-166, va fissata la configurazione di produzione e va fatto il penetration test esterno. **Demo con dati finti in locale: sì.**

## Diciannovesimo giro (4 dicembre 2026): verifica OWASP dell'accesso vero e della piattaforma

**Esito in breve: le fondamenta dell'accesso vero reggono, ma la piattaforma non va in rete prima di correggere T-154 e T-160.** Rapporto completo per il proprietario e per lo sviluppatore: `06-verifica-owasp.md`. Schede: `01-threat-model.md` §25.

Le fondamenta che reggono:
- password, sessioni, CSRF;
- secondo fattore non aggirabile;
- nessuna enumerazione;
- isolamento tra organizzazioni anche sulle rotte 0.9.2.

| # | Gravità | Che cosa succede | Correzione |
|---|---|---|---|
| T-154 | **Alta** | 50 accessi falliti da un indirizzo bloccano l'accesso a tutti da quell'indirizzo; dietro il proxy, cioè a tutti | `trustProxy` configurabile; il limite per indirizzo non respinge la password giusta |
| T-160 | **Alta** (se manca `NODE_ENV`) | Senza `NODE_ENV`: modalità dimostrativa accesa (impersonificazione con `X-Demo-User`) e cookie non `Secure` | Predefinito da produzione; demo solo esplicita |
| T-155 | Media | Limiti ai tentativi aggirati in parallelo (15 password e 14 codici TOTP valutati invece di 5) | Contatori atomici prima della verifica |
| T-157 | Media | Secondo fattore attivato dalla sessione senza password; altre sessioni aperte | Password richiesta; revoca delle altre sessioni |
| T-159 | Bassa/Media | Il responsabile di un impiego scarica per ID gli allegati delle segnalazioni di impieghi altrui | Stessa visibilità per elenco e download |
| T-156, T-158, T-161, T-162, T-163, T-164 | Bassa (T-162 Bassa/Media) | Blocco mirato di un account; amministratore che azzera il proprio secondo fattore; JSON annidato → 500; log senza indirizzo; igiene dei segreti di sviluppo; intestazioni e CSP | Vedi `06` §5 |

**Test.**
- `v19-owasp` da sola: **31 test, 21 superati, 8 falliti** (tutti `[DIFETTO]`: T-155 ×2, T-156, T-157, T-158, T-159, T-160, T-161), **2 saltati** (T-154 si prova a parte e fallisce come atteso; la prova a demo spenta si fa a mano e supera).
- Suite completa: **518 test, 501 superati, 8 falliti, 9 saltati**. Dei falliti, 7 sono `[DIFETTO]` di `v19`; 1 è un'attesa superata in `v14`, che si aspetta la banca `0.3.3` mentre il server usa la `0.3.4`: non è un difetto di sicurezza.
- `v18-auth`: 8 su 8 superati.

**Pronta per la rete con dati veri? No**: prima vanno corretti T-154, T-160, T-155 e T-157, va fissata la configurazione di produzione (`06` §1) e va fatto il penetration test esterno (`06` §9). **Demo con dati finti in locale: sì.**

### Correzioni della riprova (4 dicembre 2026, sera; contratti auth-0.1.3 e 0.9.4)

La riprova indipendente (`06-verifica-owasp.md` §0) ha confermato chiusi T-154…T-164 e trovato T-165…T-169.

| # | Stato | Come |
|---|---|---|
| T-165 | **Corretto** | `POST /users/<sé>/invite` → `409 CANNOT_INVITE_SELF`. Invito/reimpostazione, disattivazione, riattivazione e azzeramento del secondo fattore su altri utenti solo con autenticazione recente (accesso o `POST /auth/reauthenticate` con password e codice negli ultimi 5 minuti), altrimenti `403 REAUTH_REQUIRED`. Recupero dell'unico amministratore chiuso fuori: `npm run auth:create-admin` (anche `--reset-mfa`) da chi gestisce il server. |
| T-166 | **Corretto** | Rallentamento con coda FIFO ad attesa limitata (32 posti per indirizzo, coda 64, attesa 15 s, tetto globale 2000) invece del 429 a posti pieni: le richieste nuove dell'attaccante si mettono in fila dietro il titolare. Test: 10 utenti diversi entrano mentre 12 richieste sbagliate sono sempre in volo. Account esistenti e inesistenti trattati allo stesso modo (nessun oracolo). |
| T-167 | **Corretto** | Cookie `agh_device` v2 con emissione firmata (scadenza verificata dal server) e «epoca» dell'account nell'HMAC; revoca a cambio/reimpostazione password, cambio o azzeramento dei fattori, disattivazione, `POST /auth/logout-everywhere`, recupero da riga di comando. |
| T-168 | **Corretto** | User agent senza C0, C1, caratteri di formato e separatori di riga; tetto di righe contato nel database sotto lock per finestra. |
| T-169 | **Corretto** | `TRUST_PROXY` rifiuta reti più ampie di /8 e /32; in produzione l'avvio rifiuta rallentamento spento e limiti svuotati. |
| CSRF con `challengeId` | **Corretto** | Con una sessione valida nel browser serve sempre il token, anche su `mfa/setup` e `mfa/enable` con la sfida. |

Test (istanza 3100 azzerata prima di ogni esecuzione): backend **470/470**, MVP3 **79/79**; `v19-owasp` + `v20-retest-owasp` **36 superati, 4 saltati, 0 falliti**; i 3 `[IP-PREDEFINITO]` con i limiti predefiniti **3/3** (compreso `[DIFETTO T-166]`); `v18-auth` **8/8**; suite black-box completa **527 test: 515 superati, 11 saltati, 1 fallito per tempo scaduto** (`tenant-isolation`, `GET /dashboard` sotto carico), rieseguito da solo **29/29**.

Rischi che restano: posti e code del rallentamento sono in memoria per processo; un attaccante con molte decine di richieste in volo dallo stesso indirizzo può ancora riempire la coda (costo paragonabile al limite globale `RATE_LIMIT_MAX`, che vale per tutte le API); nessun avviso via e-mail; lettura di `security_events` solo dal database.

### Correzioni del diciannovesimo giro (4 dicembre 2026, backend; contratti auth-0.1.2 e 0.9.3)

| # | Stato | Come |
|---|---|---|
| T-154 | **Corretto** | Per indirizzo IP nessun blocco: oltre 50 errori rallentamento progressivo (1 s → 8 s) e al più 2 tentativi rallentati in parallelo per IP; la password giusta entra (più lentamente). `TRUST_PROXY` = elenco esplicito di proxy fidati (`true`/`*` rifiutati); istruzioni di installazione in `backend/README.md`. |
| T-160 | **Corretto** | `NODE_ENV` normalizzato; solo `development`/`test` dichiarati valgono sviluppo, tutto il resto (anche assente) è produzione: demo spenta, cookie `__Host-` + `Secure`, chiave MFA obbligatoria, `AUTH_COOKIE_SECURE=false` rifiutato. Gli script `npm run dev`/`start:dev`/`db:seed`/`db:reset` dichiarano lo sviluppo; seed e reset si rifiutano fuori sviluppo. |
| T-155 | **Corretto** | Ogni tentativo (password, TOTP, codice di recupero, collegamento, cambio password) è prenotato in modo atomico nel database prima della verifica. |
| T-157 | **Corretto** | `mfa/enable` dalla sessione richiede la password attuale; attivazione e disattivazione chiudono tutte le sessioni dell'utente. |
| T-159 | **Corretto** | Il download applica la stessa regola dell'elenco e della storia (404). |
| T-162 | **Corretto** | Tabella `security_events` (migrazione 0016): IP vero dietro proxy fidato, user agent troncato, e-mail solo come HMAC; anche tentativi su e-mail inesistenti e rifiuti anti-CSRF; aggregata per 15 minuti, tetto di righe, conservazione 90 giorni. |
| T-156 | **Corretto (con il cookie del dispositivo, OWASP)** | Il titolare entra dal proprio browser anche con l'e-mail bloccata da altri (cookie `agh_device` firmato e legato all'account, contatore suo). Da un browser mai usato il blocco resta: lì titolare e attaccante sono indistinguibili. |
| T-158 | **Corretto** | Azzeramento del proprio secondo fattore → `409 CANNOT_RESET_SELF`; sugli altri chiude sempre le sessioni. |
| T-161 | **Corretto** | Controllo iterativo con profondità massima 32 → `400`. |
| T-163 | **Corretto** | `.auth-dev-key` ristretta all'utente corrente (icacls, non bloccante); `.gitignore` alla radice per segreti, chiavi, `.env*` (salvo gli esempi), log, `node_modules`, archivi, `.sec-env`. |
| T-164 | **Corretto per l'API; resta lavoro sul frontend/hosting** | API: CSP `default-src 'none'; frame-ancestors 'none'`, `Permissions-Policy`, COOP, CORP, `X-Permitted-Cross-Domain-Policies`, HSTS con cookie `Secure`. Da fare fuori dal backend: CSP delle pagine come intestazione HTTP (con `frame-ancestors`), HSTS sul proxy, font di Google ospitati in proprio. |

Test dopo le correzioni (istanza 3100 azzerata): backend **455/455**, MVP3 **79/79**; `v19-owasp` **27 superati, 2 falliti, 2 saltati**; T-154 a parte con i limiti predefiniti **superato**; `v18-auth` **8/8**; suite black-box completa **518 test: 507 superati, 2 falliti (gli stessi due di `v19`), 9 saltati**. In `v19-owasp` restano rossi per costruzione due test `[DIFETTO]`: **T-156** (chiede che il titolare entri senza alcun elemento che lo distingua dall'attaccante: con la stessa richiesta un `200` sarebbe un oracolo della password per chiunque; la correzione usa il cookie del dispositivo, provato in `backend/test/auth.test.ts`) e **T-157** (controlla che le altre sessioni siano chiuse dopo un'attivazione **non riuscita**; le sessioni si chiudono quando il fattore cambia davvero, provato in `backend/test/owasp-round19.test.ts`).

## Diciassettesimo giro: tappa 2 di MVP 2, «Fornitori» (contratto 0.9.0)

**Esito in breve: la tappa regge su isolamento, ruoli, file e concorrenza; cede sulla segregazione dei compiti nei punti dove una persona decide su ciò che ha preparato o proposto.**

- **Difetto alto (T-143):** chi gestisce il rapporto evita la rinuncia alla penale, che spetta al CAIO, dichiarando la penale «non prevista». Funziona anche dopo che il CAIO ha respinto la rinuncia.
- **Medi:** proroga del piano senza limite, fino al 2099 (T-144); il CAIO istruisce la verifica e poi la decide (T-145); risultati della prova riscrivibili durante i pareri (T-150).
- **Bassi o bassi/medi:** T-146, T-147, T-148, T-149, T-151, T-152 (sotto).
- **Suite esistente rieseguita** sull'istanza dedicata, senza modello finto: **455 test, 411 superati, 44 saltati, 0 falliti** (38 saltati sono i test del Wizard con il modello finto, non avviato; 6 per configurazioni speciali). **Nessuna regressione** dalle estensioni del motore di workflow su impieghi, incidenti e MVP 3. Rispetto al sedicesimo giro il test T-141 ora passa.
- **Test nuovi `v17-mvp2-vendors`: 24, 12 superati, 12 falliti**: sono i 12 test [DIFETTO], che falliscono finché i difetti non sono corretti.

| # | Gravità | Che cosa succede (evidenza) | Correzione | Controllo da ripetere |
|---|---|---|---|---|
| T-143 | **Alta** | Contestazione con penale chiesta: `POST /vendor-disputes/:id/penalty {decision:"not_provided"}` → 200, anche dopo il «no» del CAIO alla rinuncia. Il passo «Rimedio» si sblocca. | `vendors/disputes.ts` `decidePenalty` e condizione `dispute_penalty_decided`: con penale chiesta `not_provided` → 409 | `v17` «T-143» (2 test) |
| T-144 | Media | `POST /remediation-plans/:id/extensions {newDueDate:"2099-12-31"}` → 200. L'orologio non va più in escalation. | `extendPlan`: `newDueDate ≤ finalDueDate`; escalation anche oltre `finalDueDate` | `v17` «T-144» |
| T-145 | Media | Il CAIO scrive risposte, verificabilità e prova di una verifica avviata da Procurement, poi la approva → 200. Stessa forma per il fascicolo del rinnovo (da codice). | Escludere dalla decisione chi ha scritto risposte, dimensioni, prova o fascicolo; congelare il fascicolo | `v17` «T-145» |
| T-150 | Media | Con la verifica già ai pareri, il responsabile dell'impiego ripubblica i risultati della prova (da «non superati» a «superati») → 200. | Risultati solo in `draft`, una volta | `v17` «T-150» |
| T-146 | Bassa/Media | Escalation del piano e rinuncia alla penale: chi decide si nomina gestore del rapporto e decide lo stesso. «Avvia l'uscita» non è mai controllato. | Rileggere il gestore alla decisione; segregazione su tutte le azioni | `v17` «T-146» (2 test) |
| T-147 | Bassa/Media | Invio della contestazione dichiarato prima che la contestazione esistesse → `sentLate: false`. | `sentAt` non anteriore alla creazione, o segnalato e confermato | `v17` «T-147» |
| T-148 | Bassa/Media | Il responsabile di un impiego legge il testo dei problemi (con «dati personali: sì») degli altri impieghi dello stesso fornitore, e l'esito delle loro verifiche in `assessmentLabel`. | Filtrare `events` e `assessmentLabel` per `system_owner` | `v17` «T-148» (2 test) |
| T-149 | Bassa | Valore 1e12 → 500; nell'import CSV il motivo dello scarto è la query SQL con i parametri. | Limiti nello schema; messaggi generici | `v17` «T-149» |
| T-151 | Bassa | Attività di una verifica di un impiego altrui leggibile per ID (la verifica dà 404). | Visibilità del task come `loadAssessment` | `v17` «T-151» |
| T-152 | Bassa | Nel database, dopo l'invio, il testo della contestazione si riscrive (il server lo blocca). | Estendere i trigger | prova manuale come `agh_app` (`01` §24) |

**Non dimostrato dall'esterno:** T-153, il rinnovo può non partire mai se l'orologio gira fra le 23 e mezzanotte UTC del giorno di avvio (data di Roma contro data UTC; da codice). Anche T-144 agisce sull'orologio: l'ho ricavato dal codice, non con un giro dell'orologio a data spostata.

**Che cosa ha retto:**
- ID di altri tenant e fuori perimetro nel corpo, anche annidati (`evidenceDocumentIds[]`, `systemIds[]`, `slaId`, `actionId`, `internalReferentId`, `proposalDocumentId`);
- ruoli di HR, auditor e board;
- campi calcolati inviati dal client;
- misure parallele dello stesso periodo;
- escalation con richieste contemporanee (una sola attività);
- termini del piano bloccati;
- file non ammessi e travestiti, nomi con percorsi;
- formule nei CSV, limiti di righe e dimensione;
- «una prova, più usi» con la seconda persona;
- nessuna cancellazione nel database.

Dettagli e passi: `01-threat-model.md` §24.

**Pronta per una demo con dati inventati? Sì**, ma consiglio di correggere prima T-143: in demo si mostra proprio la penale e la rinuncia, e il difetto si vede con due clic. Gli altri difetti non compaiono nel percorso dimostrativo.

## Sintesi per la direzione (sedicesimo giro)

**Rischio complessivo: basso-medio.**
- La nuova impostazione delle identità in MVP 3 **regge come impostazione**:
  - nessuna verifica si registra prima di sapere chi è la persona;
  - l'indipendenza si ricalcola a ogni lettura;
  - tutte le varianti trovate nei sei giri precedenti sono chiuse per costruzione.
- I due difetti nuovi sull'identità **non sono varianti dello stesso problema**:
  - uno riguarda la contestazione, che toglie una persona dalla popolazione senza una seconda persona;
  - l'altro la concorrenza del calcolo alla lettura, che duplica attività ed eventi.

  Sono bassi o medi e si correggono in un punto ciascuno.
- T-139 e T-140 del Wizard sono chiusi, anche contro le vie laterali che ho provato.

**Esito della suite completa** (dopo l'azzeramento dei dati di prova, con il modello finto): **455 test, 448 superati, 1 fallito (T-141), 6 saltati.**
- I 6 saltati richiedono configurazioni speciali.
- T-142 è una gara: nel giro completo il test è passato per tempi favorevoli. L'ho riprodotto in tre prove su quattro: 6 doppioni in una prova manuale, 5 nel test eseguito da solo, di nuovo fallito in una ripetizione.
- I dodici test d'identità dei giri 10–15, adattati, passano. Nessuna regressione.

**Gravità** (scala semplice, non CVSS):
- **Alta**: dati riservati a chi non deve vederli, oppure un controllo chiave aggirato senza complici.
- **Media**: un controllo aggirato a una condizione.
- **Bassa**: effetto minore.

## Esito dei punti del quindicesimo giro

| Punto | Esito | Come l'ho provato |
|---|---|---|
| T-138 e tutte le varianti d'identità precedenti | **chiusi per costruzione** | Le dodici prove dei giri 10–15, adattate alla sequenza nuova, passano. Una verifica prima dell'identità viene rifiutata, anche per persone importate da file. Una qualificazione che perde l'indipendenza (cambio di owner) va in riesame e non conta più in nessuna vista. Una persona chiusa non si ricollega. |
| T-139 righe unite | chiuso | L'esame è specifico anche se la riga delicata è la seconda, e anche con righe quasi uguali. |
| T-140 racconto riscritto | chiuso | Il motivo d'esame scatta anche senza assistente, e anche con ritocchi a piccoli passi senza parole dell'elenco. |

## Difetti aperti, in ordine di priorità

| # | Gravità | Che cosa succede (evidenza) | Esempio di sfruttamento | Correzione | Controllo da ripetere | Priorità |
|---|---|---|---|---|---|---|
| T-141 | Bassa/Media | La persona collegata correttamente (stesso nome) risponde «No, non sono io». La persona si chiude subito: la riga critica esce dal denominatore finché HR non la reinserisce. | Un sorvegliante non qualificato fa salire la copertura da solo, e può ripeterlo a ogni reinserimento. | Con la contestazione la riga resta «identità da chiarire» e conta nel denominatore; oppure, se il nome è lo stesso, decide una seconda persona. | `v16` «T-141» | Prima del pilota |
| T-142 | Bassa/Media | Sei letture contemporanee dopo la perdita d'indipendenza: 5–6 eventi e altrettante attività di riesame per la stessa qualificazione. | Registro e attività di HR pieni di doppioni; una lettura che scrive. | Passaggio in riesame con un aggiornamento condizionato (solo se ancora valida) o nel job delle scadenze. | `v16` «T-142» | Prima del pilota |

Riferimenti utili per l'audit: GDPR art. 32 e art. 35 (DPIA), NIS2 art. 21, ISO/IEC 27001. Questo documento è una prova del lavoro svolto, non una certificazione.

## La nuova impostazione regge? Conviene fermare i giri interni?

- **Sì, regge come impostazione.** Ho attaccato l'impostazione, non le varianti vecchie:
  - letture fuori dal calcolo centrale: non ne ho trovate;
  - persona chiusa e reinserita;
  - persona creata da file;
  - collegamento in attesa;
  - chiusura chiesta da HR;
  - concorrenza.

  Il risultato è sempre quello giusto: nessuna qualificazione resta valida quando non dovrebbe. I due difetti trovati sono di un'altra natura (un effetto collaterale della contestazione, un problema di concorrenza nella scrittura) e non nascono dal problema d'impostazione di prima.
- **Conviene fermare i giri interni a tappeto e passare al penetration test esterno**, dopo la correzione di T-141 e T-142. Gli ultimi giri trovano difetti sempre più piccoli, e il valore aggiunto è ormai nelle aree che restano fuori dal mio perimetro: login reale, infrastruttura, segreti, browser, più copie del server.
- La suite automatica (oltre 450 test) resta il controllo da ripetere a ogni rilascio.
- Consiglio un giro interno breve, mirato, **solo** su ciò che verrà aggiunto da qui in poi.

## Elenco unico di ciò che resta aperto (tutti i giri)

Da passare al penetration tester esterno e al legale.

### A. Difetti confermati, non ancora corretti
1. **T-141 (Bassa/Media)**: la contestazione toglie la persona dalla popolazione senza una seconda persona. Nel diciassettesimo giro il suo test passa: correzione da confermare con un giro mirato.
2. **T-142 (Bassa/Media)**: doppioni di attività ed eventi con letture contemporanee.
3. **T-143 (Alta)**: penale prevista dichiarata «non prevista» senza il CAIO.
4. **T-144 (Media)**: proroga del piano senza limite.
5. **T-145 (Media)**: il CAIO istruisce e decide la stessa verifica (e il rinnovo).
6. **T-150 (Media)**: risultati della prova riscrivibili durante i pareri.
7. **T-146, T-147, T-148 (Bassa/Media)**: segregazione fotografata nelle decisioni fuori percorso; invio retrodatato; dati di altri impieghi al responsabile di un impiego.
8. **T-149, T-151, T-152 (Bassa)**: errore 500 e SQL nel CSV; attività altrui per ID; trigger incompleti.
9. **T-153 (da codice)**: avvio del rinnovo e fuso orario.
10. ~~T-154…T-163~~ corretti il 4 dicembre e **verificati con la riprova** (`06-verifica-owasp.md` §0): T-155, T-156, T-157, T-159, T-160, T-161 e T-163 chiusi; T-154, T-158 e T-162 chiusi con le riserve qui sotto.
11. ~~T-164 (Bassa), parte frontend~~: chiuso lato codice nella quinta tornata (CSP nel `<meta>`, caratteri locali). Resta al rilascio: intestazioni HTTP sul proxy come in `frontend/README.md` (correggere l'esempio nginx per `/assets/`) e nuovo build.
12. ~~T-165…T-169~~ corretti (auth-0.1.3) e verificati con la terza riprova: T-167 e T-168 chiusi; T-165 (→ T-170), T-166 (saturazione con circa 96 richieste in volo per indirizzo) e T-169 (→ T-171) chiusi con riserva.
13. ~~T-170 (Media)~~: chiuso in auth-0.1.4 e verificato con la quarta riprova (con esso T-165 senza riserve).
14. ~~T-171, T-172 (Bassa)~~: chiusi in auth-0.1.4 e verificati con la quarta riprova (con essi T-169 senza riserve).
15. ~~T-173 (Bassa)~~: chiuso e verificato nella quinta tornata (`PROD_LIMITS`).
16. ~~T-174 … T-179~~ (Sorveglianza e configurazione): corretti in sorv-0.2.1 e **verificati con la sesta riprova**. Residui: SoD-7 non imposta dal database; CSV dello stesso mese in file separati senza tetto di versioni; in produzione ancora accettati blocco degli account senza tetto e database remoto senza TLS (`06-verifica-owasp.md` §0.4).
17. ~~T-180 (Bassa), Sorveglianza~~: chiuso in sorv-0.2.2 e verificato nella settima tornata (il CAIO custode può solo rimandare). Chiusi anche i residui del punto 16 (tetto delle versioni, SoD-7 nel database, tetti di blocco), salvo il TLS verso il database (→ T-182).
18. ~~T-181 (Bassa), Sorveglianza~~: chiuso in sorv-0.2.3 (ottava riprova), ma la correzione apre T-190.
19. ~~T-182 (Bassa), configurazione~~: chiuso in auth-0.1.5 (provato chiamando il controllo, non con un avvio vero).
20. ~~T-183 (Media), Verifiche~~: chiuso in audit-0.3.0 (legami → «da valutare», valuta il CAIO senza conflitti, testo nascosto); il registro dei coinvolgimenti apre T-189.
21. ~~T-184 (Bassa/Media), Verifiche~~: chiuso; residuo basso: quasi-duplicati dei criteri accettati.
22. ~~T-185 (Media), Verifiche~~: chiuso (SoD-AUD-4; decide il vertice).
23. ~~T-186 (Media), Verifiche~~: chiuso (stessa azione riaperta, prova nuova obbligatoria); ricorrenze senza tetto.
24. ~~T-187 (Bassa), Verifiche~~: chiuso (serializzazione, quote esatte, nessun 500).
25. ~~T-188 (Bassa), Verifiche~~: chiuso (200 + 409).
26. ~~T-189 (Media), Verifiche~~: chiuso per il registro in audit-0.4.0 (due persone, SoD-AUD-5); aggirato dai coinvolgimenti dedotti → T-192.
27. ~~T-190 (Alta), Sorveglianza~~: chiuso in sorv-0.3.0 (contributori di tutti i giri, vertice di riserva, custode che può solo rimandare).
28. ~~T-191 (Bassa), utenti~~: chiuso in parte (incarichi chiusi, avvisi, giro delle scadenze); resta T-194.
29. ~~T-192 (Alta), Verifiche/Sorveglianza~~: chiuso in audit-0.5.0 per gli incarichi coperti dalla guardia (SoD-AUD-6/7); variante sul verificatore delle azioni → T-196.
30. ~~T-193 (Media), utenti/Verifiche~~: chiuso (sospensione, annullamento motivato da chi è ammesso, ripresa).
31. ~~T-194 (Bassa), utenti~~: chiuso per la parte dichiarata; le attività riassegnate non tornano → T-197.
32. ~~T-195 (Bassa), Sorveglianza~~: chiuso (`/audit/board-decisions`, `/oversight/board-fallbacks`, indicatori).
33. ~~T-196 (Media), Verifiche/azioni~~: chiuso in audit-0.6.0 (punto unico: 400 alla nomina, 403 alla verifica).
34. ~~T-197 (Bassa), utenti~~: chiuso in parte (`task_handoffs`); la regola «già lavorata» trattiene troppo → T-200.
35. ~~T-198 (Bassa), Verifiche~~: chiuso (invito, rifiuto, rimozione da chi è ammesso, vista minima).
36. ~~Causa strutturale (decima riprova)~~: rimedio fatto (punto unico, registro con scansione, `can_assign`). Restano la classificazione mutabile del dovere e la deduzione non legata all'assegnazione (→ T-199).
37. ~~T-199 (Alta), Verifiche/Sorveglianza~~: chiuso nella dodicesima riprova (`duty_kind` immutabile, `duty_assignments`, SoD-AUD-10, classificazione dei compiti immutabile).
38. ~~T-200 (Bassa), utenti~~: chiuso nella dodicesima riprova (passaggio per attività: 54 passate, 55 tornate, nessun doppione).
39. ~~T-201 (Media), Verifiche/azioni~~: chiuso nella tredicesima riprova (`decideVerification`, SoD-VER-1/2/3, trigger 0027). Testo originale: chi verifica la «verifica anticipata» non passa dal punto unico. L'auditor può nominare come verificatore il responsabile verificato (PATCH `verifierId` → 200). Inoltre Compliance (Laura, owner del sistema e verificata) la chiude come «efficace» senza essere nominata (200), perché i ruoli di verifica possono verificare qualunque azione ed `excludedFromVerification` esclude solo l'owner dell'azione. Rimedio: per `early_verification` il verificatore viene solo da `governing`; l'esclusione dei verificati va nel punto unico.
40. **Rischio residuo accettato (da documentare):** chi ha le credenziali di `agh_app` può impostare `app.user_id` e `app.auto_assign` e creare un compito di approvazione falso. Con questo fa avanzare una versione, rifiuta a nome dell'invitato e mette un membro della squadra come owner. Rimedio proporzionato: custodia delle credenziali (gestore dei segreti, rotazione, accesso solo dal server) e registro degli eventi esterno e non modificabile (WORM o catena di hash). Un ruolo di database separato non autentica la persona e non basta.
41. ~~T-202 (Alta), incidenti~~: chiuso nella quattordicesima riprova (SoD-RED-1, `pickDecider`, `decideDecisionParty`). Testo originale: gravità più bassa, esclusione di una comunicazione dovuta, revoca di una misura e ratifica della misura urgente andavano al responsabile dell'impiego, se CAIO o Compliance.
42. ~~T-203 (Media), evidenze~~: chiuso nella quattordicesima riprova. Il responsabile dell'impiego può respingere un'evidenza ma non approvarla.
43. **Debito** (aggiornato nella quattordicesima riprova): nella scansione degli atti il tipo `duty`/`work` è scritto a mano. Chi approva il rinvio di un'azione esclude solo il responsabile dell'azione. Il responsabile dell'impiego registra i risultati dei test propri del fornitore. Le attività di decisione di un utente disattivato sono solo segnalate, non riassegnate. I 7 atti di MVP3 sono coperti dalla suite MVP3, ma non li ho provati a mano.
44. ~~T-204 (Media), azioni correttive~~: chiuso nella quindicesima riprova. Il riesame va a chi non è parte, compreso il responsabile dell'impiego. Testo originale: al terzo rinvio il riesame (`action_review`) va al CAIO escludendo solo il responsabile dell'azione. Se il CAIO è responsabile dell'impiego dell'incidente, ritira lui l'azione correttiva (200, azione `withdrawn`). Rimedio: per `action_review` e `action_postponement`, mettere tra le parti anche il responsabile dell'impiego e il gestore dell'incidente, oppure trattare «ritira» come riduzione della tutela.
45. ~~T-205 (Media), comunicazioni~~: chiuso nella quindicesima riprova (decadenza immediata, invio e ritorno a «dovuta» sempre possibili). Testo originale: quando tutti sono parti, l'esclusione di una comunicazione dovuta resta senza assegnatario, con un messaggio chiaro. Ma l'esclusione in sospeso blocca sia l'invio della comunicazione sia il ritorno a «dovuta» (409 entrambi), e il termine di legge corre. Rimedio: l'invio, che aumenta la tutela, deve restare sempre possibile, e chi ha proposto l'esclusione deve poterla ritirare.
46. ~~T-206 (Media), riassegnazione dopo una disattivazione~~: chiuso nella sedicesima riprova (ruoli fissati alla nascita, SoD-RED-2). Testo originale: `DECISION_REASSIGN_ROLES` non tiene conto di chi ha chiesto. La gravità più bassa chiesta dal CAIO, che in modalità enterprise autorizza il vertice, passa a Compliance quando il vertice è disattivato, e Compliance la autorizza (200). Rimedio: riassegnare con la stessa funzione della scelta iniziale; senza decisore, la proposta decade.
47. ~~T-207 (Bassa), avvisi urgenti a raffica~~: chiuso nella sedicesima riprova (`NO_DECIDER`, tetto per oggetto, avviso accorpato). Testo originale: una riduzione senza decisore decade subito ma si ripropone senza limite. 12 proposte hanno prodotto 24 avvisi urgenti a CAIO e vertice. Rimedio: un'attesa prima di riproporre, oppure un avviso solo per la prima decadenza.
48. **Debito (quindicesima riprova):** etichetta di `POST /wizard/sessions/:id/close` («atto su di sé», ma la chiudono anche il CAIO, Compliance e il responsabile dell'impiego); ciclo «riesame che decade e si richiede», senza effetto sulla scadenza. Aggiornato nella sedicesima riprova: l'etichetta di `close` è corretta, con motivazione obbligatoria e avviso all'autore (provato). Il ciclo del riesame si ferma con `NO_DECIDER` secondo lo sviluppatore (non provato: serve un riesame senza decisore e poi un nuovo rinvio).
49. ~~**T-208 (Bassa), disponibilità del giro quotidiano**~~ — chiuso nella diciassettesima riprova (giro isolato per oggetto, `job_item_failures`, `GET /jobs/failures`).
50. ~~**Debito (sedicesima riprova)**~~ — chiuso nella diciassettesima riprova: l'avviso accorpato torna «non letto», i ruoli delle evidenze sono sotto una sola regola, c'è un evento d'insistenza al giorno e `POST /reductions/reopen`.
51. ~~**T-209 (Media), catena degli eventi di sicurezza**~~ — chiuso nella diciottesima riprova (0032). Testo originale:
    - Con le credenziali `agh_app` si sposta all'indietro `last_at` (il guard non lo controlla). Poi `security_events_close_segment(now() - 31 days)` cancella eventi recenti, anche quelli di oggi, e di tutte le catene. L'àncora fa sembrare tutto una conservazione regolare e `audit:verify` dice «INTEGRA».
    - Rimedio: `last_at` solo in avanti (ed entro poco dal momento attuale); chiusura solo se sia `first_at` sia `last_at` sono più vecchi del limite.
52. **Rischio residuo (diciassettesima riprova), durata delle transazioni:**
    - Nessun `statement_timeout`, `lock_timeout` o `idle_in_transaction_session_timeout`.
    - Una transazione rimasta aperta mentre tiene il lock di una catena blocca tutte le scritture del registro di quel tenant. Rimedio: limiti sul ruolo `agh_app`.
53. **Debito (diciassettesima riprova):**
    - `category` è null nelle righe di `job_item_failures`, e il titolo dell'avviso `job.items_failed` è generico.
    - Contatore, `last_at` nel futuro e `user_agent` (da null) degli eventi di sicurezza sono modificabili e fuori dalla riga canonica. Con `last_at` nel futuro il segmento non si chiude più.
    - La riapertura del tetto delle riduzioni si può ripetere subito, senza limite (resta l'evento). *(Diciottesima riprova: lo sviluppatore dichiara una volta ogni 30 giorni, `REOPEN_LIMIT`, **non provato**; i limiti di sessione ci sono per il pool dell'applicazione, non per CLI e giro separato.)*
54. ~~**T-210 (Alta), la parte in causa decide tramite una persona creata o nominata da sé**~~ — chiuso nella diciannovesima riprova per il caso provato (proposta e conferma, collegamento solo a chi conferma, parte ereditata per un anello); aggirato per altre strade → T-215…T-218. Testo originale:
    - L'amministratore responsabile di un impiego crea un CAIO con `POST /users` (il collegamento d'invito torna a lui: imposta password e secondo fattore), oppure nomina CAIO una persona di comodo con `POST /users/:id/role`.
    - Le riduzioni della tutela sul suo impiego vanno a quella persona invece che al vertice, e vengono approvate. Nessun avviso al vertice o agli altri CAIO.
    - Rimedio: provenienza della nomina tra le parti in causa; conferma di un secondo per i ruoli di governo; avviso al vertice; invito spedito all'interessato e non restituito all'amministratore per i ruoli di governo.
55. ~~**T-211 (Media), testi riscritti in uscita**~~ — chiuso nella diciannovesima riprova (elenco positivo di campi, registro escluso). Testo originale:
    - Il gancio `preSerialization` applica il glossario anche al titolo e alla nota di una prova scritti da una persona, a `summary` del registro (codici tolti, nomi cambiati) e ai titoli che riportano testo altrui.
    - Rimedio: solo i testi generati dal server, con un elenco positivo di campi; mai registro, note e nomi.
56. ~~**T-212 (Bassa)**~~ — chiuso nella diciannovesima riprova. Testo originale: da auditor a ruolo operativo, la verifica in fase di seguito resta guidata dalla persona, che non è più auditor; non viene sospesa né passata, anche senza altri auditor.
57. ~~**T-213 (Bassa)**~~ — chiuso nella diciannovesima riprova (SoD-AUD-11, solo frasi predefinite). Testo originale: il responsabile dell'impiego verificato sollecita l'auditor (attività della verifica) con un messaggio suo.
58. **T-214 (Bassa)** — chiuso in parte nella diciannovesima riprova (trigger e guardia: il cambio di ruolo dal database lascia `db.role_or_admin_changed`). Restano: l'`INSERT` di una persona già CAIO senza evento; l'autore dell'evento preso da `app.user_id` (falsificabile) e sempre «agh_owner»; `role_appointments` scrivibile da `agh_app`. Testo originale:
    - Con le credenziali `agh_app`, `set_config('app.role_change','on')` permette `UPDATE users.role` senza evento; `auth_accounts.is_admin` è modificabile; con `app.tenant_id` impostato a mano si inseriscono persone in un altro tenant.
    - Rimedio: un trigger che scriva nel registro ogni cambio di ruolo e di amministratore.
59. **Rischi residui e debito (diciottesima riprova):**
    - la verifica quotidiana della catena tiene il lock del tenant per tutta la sua durata (stimata oltre `lock_timeout` sopra circa 200.000 eventi);
    - il CLI della catena e `run-deadlines.ts` sono senza limiti di sessione;
    - il contatore degli eventi di sicurezza non ha limite per transazione;
    - l'ultimo vertice e l'ultimo auditor si tolgono senza avvisi;
    - il primo sollecito blocca per 24 ore anche quelli degli altri;
    - gli inviti a raffica non hanno un limite proprio.

    *(Diciannovesima riprova: chiusi il tetto per transazione del contatore, il lock della verifica quotidiana (ora a segmenti) e gli avvisi sull'ultimo vertice o auditor; il limite degli inviti è dichiarato, **non provato**.)*
60. **T-215 (Alta), calzino con ruolo ordinario:**
    - L'amministratore parte in causa invita una persona con ruolo ordinario (Security): il collegamento torna a lui, che imposta password e secondo fattore.
    - Con quella persona approva una prova dell'impiego di cui è responsabile (`POST /evidence/:id/review`, 200).
    - Rimedio: la parte in causa si eredita anche da chi ha creato l'account (non solo dalle nomine di governo), oppure chi rivede le prove di un impiego non è una persona creata da una parte di quell'impiego.
61. **T-216 (Media), eredità di un solo anello:**
    - Franco → (conferma del vertice) amministrazione a un calzino; il calzino → (conferma del vertice) CAIO a un secondo calzino; il secondo calzino decide la riduzione sull'impiego di Franco (200).
    - Rimedio: eredità lungo tutta la catena di nomine e di creazioni di account; nella proposta, mostrare a chi conferma da chi è stato creato e nominato chi propone.
62. **T-217 (Media), modalità «nessuna seconda persona»:**
    - Se l'unica seconda persona ammessa è la persona interessata (Roberto, vertice → Compliance) o viene disattivata, il cambio si applica subito; da lì le nomine dell'amministratore passano con il solo periodo di attesa e il collegamento va a chi propone.
    - Rimedio: in assenza di seconda persona le nomine di governo restano in attesa; togliere l'ultima seconda persona richiede essa stessa una conferma.
63. **T-218 (Alta), presa dell'account di chi conferma:**
    - L'amministratore chiede `POST /users/<vertice>/invite`: la persona interessata non può confermare e non c'è nessun altro, quindi il collegamento di reimpostazione torna all'amministratore. Lui imposta la password del vertice, accede come lui e conferma le proprie proposte (provato: 200). Anche `POST /users/:id/mfa/reset` sul vertice è immediato.
    - Rimedio: collegamenti e azzeramenti del secondo fattore per chi può confermare non tornano mai a chi li chiede; senza una seconda persona si consegnano fuori banda o restano in attesa.
    *(Ventesima riprova: T-215, T-216, T-217 e T-218 chiusi.)*
64. **Debito (diciannovesima riprova):**
    - ~~le proposte di ruolo non scadono~~ (chiuso nella ventesima: scadono dopo 14 giorni);
    - ~~il secondo fattore non è chiesto a chi conferma un ruolo di governo~~ (chiuso nella ventesima). Resta un residuo: si guarda l'account, non il modo in cui è stata aperta la sessione;
    - `presentation` toglie dai titoli scritti dalle persone le stringhe simili a codici;
    - `event_chain_progress` è scrivibile da `agh_app`, e una ripresa della verifica è registrata come verifica completa.
65. **T-219 (Media), Confronto: riferimento sostituito cambiando il tipo.**
    - Un riferimento interno approvato viene rimpiazzato subito da una «fonte esterna» inviata da Compliance (201), senza seconda persona.
    - Rimedio: in `comparison-service.ts:88` il confronto per decidere se il valore si abbassa deve valere per il riferimento attivo dell'indicatore, qualunque sia il tipo.
66. **T-220 (Media), Iniziative: chi riscrive il beneficio lo misura.**
    - Compliance riscrive definizione e obiettivo e poi registra il valore di partenza (200).
    - Un'altra persona sovrascrive il valore già registrato (200).
    - Rimedio: chi ha scritto o modificato il beneficio non lo misura; il valore di partenza, una volta registrato, si corregge solo con motivazione e seconda persona.
67. **T-221 (Media), Relazione al vertice: l'origine di chi prepara rivede.**
    - `withOrigins` allarga solo ai discendenti delle parti. Chi ha creato l'account di chi prepara rivede e approva (200).
    - Rimedio: per SoD-BRD-1 e SoD-BRD-2 includere anche gli antenati, come dice il contratto.
68. **T-222 (Bassa):** nessun avviso alla persona quando le si azzera il secondo fattore.
69. **T-223 (Bassa):** `POST /integrations` accetta `X-Demo-User` senza sessione.
70. **T-224 (Bassa):** codici di seguito fissi nel seme degli usi non autorizzati.
    *(Ventunesima riprova: T-219, T-220, T-221, T-222, T-224 chiusi; T-223 chiuso con un residuo Basso, perché la decisione accetta ancora l'intestazione dimostrativa.)*
72. **T-225 (Media), rapporto della verifica anticipata bloccato.**
    - `assurance/service.ts`, emissione del rapporto: `declareDone(..., verifierId: caio.id)` sceglie il primo CAIO che non è chi agisce né il responsabile dell'impiego.
    - Con le origini nei due versi, se quel CAIO è legato a una parte, `SoD-VER-1` risponde 403 e il rapporto non si emette. Anche cambiando a mano il verificatore dell'azione non si esce.
    - Rimedio: usare la scelta comune del decisore (`verificationPool` / deciders) e, se non c'è nessuno, lasciare l'azione senza verificatore con l'avviso di chi manca, invece di bloccare il rapporto.
73. **T-226 (Bassa):** dopo un ritiro approvato, il primo riferimento vale subito anche se bassissimo. Rimedio: confrontarlo con l'ultimo in vigore prima del ritiro.
74. **T-227 (Bassa):** `/auth/reauthenticate` imposta `mfa_at` anche con un codice di recupero. Rimedio: solo con il codice dell'app, come all'accesso.
74b. **T-228 (Bassa):** l'azzeramento del secondo fattore registra chi agisce come origine per 12 mesi, anche se non gli dà l'accesso all'account. Provato: dopo l'azzeramento di Marco, Franco non approva più le prove né accetta i rischi degli impieghi di Marco. Rimedio: niente origine per `mfa_reset` se la persona ha già la sua password, oppure una durata breve.
75. **Limite di progetto (ventunesima):**
    - Origini da creazione e invito anche con il collegamento consegnato per e-mail.
    - Fotografie del confronto del trimestre in corso, e di quelli passati mai scritti, falsificabili con le credenziali `agh_app`.
76. **Da provare (ventesima riprova, visti solo nel codice; aggiornato nella ventunesima, vedi `06` §0.2):** elenco in `06` §0.7, cioè:
    - anonimato di cultura e usi non autorizzati;
    - `app.chain_hash`;
    - testa firmata ripresentabile;
    - funzioni del database `agh_comparison_snapshot_write`, `agh_record_appointment` e `agh_record_origin` chiamabili da `agh_app`.

### B. Limiti dichiarati, da tenere sotto controllo
3. **Chi dichiara il falso nel Wizard** (T-103): racconto innocuo fin dall'inizio, dettagli delicati solo nelle risposte o nei messaggi senza assistente.
4. **Lettura di comodo** (T-104).
5. **Due persone d'accordo**:
   - HR e chi verifica;
   - HR e la seconda persona della chiusura;
   - CAIO e Compliance che cambiano l'owner di un impiego, mandando in riesame qualificazioni altrui.
6. **Oscuramento parziale verso il fornitore del modello**: nomi, indirizzi e dati sanitari scritti a parole. Servono DPIA e accordi con il fornitore.
7. **Aggregati sulle persone**: confrontando i numeri nel tempo si può dedurre qualcosa di un singolo.
8. **Sessione riaperta con un racconto davvero diverso**: non riconosciuta.
9. **Al massimo 3 stesure lette dall'assistente all'invio**: le altre sono comunque confrontate dal server.
10. **Il fornitore del modello riceve racconti e messaggi** (oscurati in parte).

### C. Decisioni del proprietario
11. Il Wizard come **unica via** per registrare un progetto.
12. **Soglie e tetti**:
    - citazioni;
    - sperimentazioni (180 giorni);
    - sessioni (30 giorni, 20 aperte);
    - soglia di numerosità (5 persone);
    - quota per persona;
    - somiglianza 0,75 delle stesure.
13. Suggerimenti del modello che riducono gli obblighi **in modo indiretto**.
14. **Campionamento** dell'auditor; conservazione degli eventi di consultazione.
15. **Testimone, dichiarazione d'identità e concessione nelle mani dello stesso HR.**
16. **Contestazione dell'identità**: deve scadere? Deve servire una seconda persona (T-141)?

### D. Fuori perimetro o non verificato, da affidare al penetration test esterno
17. **Login reale** (SSO e MFA), senza il quale il registro non prova chi ha agito (T-13).
18. **Infrastruttura**: TLS, cifratura, backup e ripristino, archivio dei file, antivirus.
19. **Segreti**: gestore dei segreti e rotazione della chiave del modello.
20. **Frontend nel browser**: XSS, CSRF, intestazioni.
21. **Più copie del server**: provate una volta (dodicesimo giro); il calcolo alla lettura non è stato provato su più copie.
22. **Dati già presenti**: qualificazioni concesse con le regole precedenti (query degli sviluppatori) e sessioni sulla banca 0.3.2.
23. **Attività di MVP 1 senza criterio di visibilità.**
24. **Negazione del servizio su larga scala** e **ingegneria sociale**.

## Giudizio

- **Demo con dati inventati:** sì.
- **Tappa 2 «Fornitori», demo con dati inventati:** sì, meglio dopo la correzione di T-143.
- **Pilota con dati reali:** dopo la correzione di T-141 e T-142, di T-143…T-152, le decisioni del punto C, i controlli del punto D e il penetration test indipendente.

Sul piano applicativo il prodotto è pronto per passare a un penetration test esterno.

## Limiti che restano dopo il giro 22 (dichiarati dal backend, migrazione 0052)

Scritto da chi sviluppa il backend, non da chi verifica: da riprovare. Riguardano chi possiede le credenziali del
database dell'applicazione (`agh_app`), non chi usa l'API.

- **Fotografie del confronto.** Con `agh_app` si scrive ancora, tramite `agh_comparison_snapshot_write`, una
  fotografia con numeri coerenti ma inventati: il trimestre in corso (che si riscrive fino all'ultimo giorno) e i
  trimestri passati mai scritti. Il database non può ricalcolare gli indicatori (vengono dai dati di tutti i presìdi)
  e la data del server si può spostare (`REFERENCE_DATE`), quindi non può nemmeno dire con certezza quale trimestre è
  «chiuso». Restano rifiutati: ripresa di un trimestre già chiuso, numeri incoerenti, gruppi negativi (0051).
  Lo stesso vale per `governance_snapshots`.
- **Origini false «di oggi».** Con `agh_app` si registra ancora un'origine tra due persone con la data di oggi
  (`agh_record_origin` rifiuta tipi sconosciuti e date retrodatate). L'effetto è **più** persone escluse dalle
  decisioni, mai meno: può rallentare il lavoro, non aggirare una regola. Le righe non si cancellano.
- **Nomine senza seconda persona.** Ora l'attesa registrata è di almeno 24 ore (prima bastava un secondo). Resta che
  con `agh_app` si può registrare una nomina «in attesa» la cui data di partenza è quella di oggi: il database non può
  sapere se la proposta è davvero rimasta aperta quel tempo, perché l'orologio del server si sposta.
- **Cambio dell'e-mail di un'altra persona.** Oggi nessuna rotta lo permette. Se verrà aggiunta, dovrà registrare
  un'origine (regola delle origini, `contratto-api.md` 0.24.0).
