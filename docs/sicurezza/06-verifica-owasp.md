# Verifica di sicurezza secondo OWASP — accesso vero e piattaforma

4 dicembre 2026 · diciannovesimo giro · per il proprietario del progetto e per lo sviluppatore che correggerà

> **Che cosa è questo documento.** È una verifica interna fatta da un agente AI con accesso al codice e a un'istanza di prova locale (porta 3100, database `agh_sec`, dati finti). Combina lettura del codice (white box) e richieste reali (black box). **Non è un penetration test indipendente e non certifica nulla.** Prima di mettere la piattaforma in rete con dati veri serve comunque un test esterno fatto da professionisti (§8).
>
> Difetti nuovi: **T-154 … T-164**. Schede tecniche anche in `01-threat-model.md` §25. Test automatici: `tests/specs/v19-owasp.test.ts` (helper `tests/src/v19.ts`).
>
> **Aggiornamenti.**
> - Seconda riprova (auth-0.1.2): difetti nuovi **T-165 … T-169**, §0.B. Test: `tests/specs/v20-retest-owasp.test.ts`.
> - Terza riprova (auth-0.1.3, 4 dicembre 2026, notte): difetti nuovi **T-170 … T-172**, §0.C. Test: `tests/specs/v21-retest-owasp.test.ts`.
> - Quarta riprova (auth-0.1.4, 5 dicembre 2026): T-170, T-171 e T-172 chiusi; difetto nuovo T-173, §0.D. Test: `v21` aggiornato.
> - Quinta tornata (5 dicembre 2026): T-173 chiuso, T-164 chiuso anche per il frontend (lato codice); prima verifica del presidio «Sorveglianza umana» (sorv-0.2.0): difetti nuovi T-174 … T-179, §0.E. Test: `tests/specs/v22-oversight.test.ts`.
> - Sesta riprova (5 dicembre 2026, sorv-0.2.1): T-174 … T-179 chiusi; difetto nuovo T-180, §0.F. Test: `v22` aggiornato.
> - **Settima tornata (5 dicembre 2026, sorv-0.2.2 e audit-0.2.0):** T-180 chiuso; difetti nuovi **T-181 … T-188** (uno della sorveglianza, uno della configurazione, sei del nuovo presidio «Verifiche indipendenti»). Stato in §0.G. Test: `v22` aggiornato e `tests/specs/v23-assurance.test.ts`.
> - **Ottava riprova (5 dicembre 2026, audit-0.3.0, sorv-0.2.3, auth-0.1.5):** T-181 … T-188 chiusi; difetti nuovi **T-189 (Media), T-190 (Alta), T-191 (Bassa)**. Stato in §0.H. Test: `v22` e `v23` aggiornati.
> - **Nona riprova (7 dicembre 2026, sorv-0.3.0, audit-0.4.0):** T-189 e T-190 chiusi; T-191 chiuso in parte; residui chiusi. Difetti nuovi **T-192 (Alta), T-193 (Media), T-194 (Bassa), T-195 (Bassa)**. Stato in §0.I. Test: `v22` e `v23` aggiornati, `tests/src/v19.ts` (sessione dell'amministratore anche tra file diversi).
> - **Decima riprova (8 dicembre 2026, audit-0.5.0, sorv-0.3.1, auth-0.1.6):** T-192, T-193, T-195 chiusi; T-194 chiuso per la parte dichiarata. Difetti nuovi **T-196 (Media), T-197 (Bassa), T-198 (Bassa)**. Giudizio d'insieme sulle regole d'indipendenza in §0.J. Test: `v23` aggiornato.
> - **Undicesima riprova (8 dicembre 2026, audit-0.6.0, sorv-0.3.2, auth-0.1.7, rimedio strutturale):** T-196 e T-198 chiusi, T-197 chiuso in parte; difetti nuovi **T-199 (Alta), T-200 (Bassa)**. Giudizio sul rimedio in §0.K. Test: `v23` aggiornato.
> - **Dodicesima riprova (8 dicembre 2026, audit-0.7.0, sorv-0.3.3, auth-0.1.8):** T-199, T-200 e i residui del database chiusi (salvo chi ha le credenziali `agh_app`). Difetto nuovo **T-201 (Media)**. **Giudizio sui cinque punti** in §0.L. Test: `v23` aggiornato.
> - **Tredicesima riprova (8 dicembre 2026, audit-0.8.0, sorv-0.3.4, openapi 0.12.0, registro degli atti):** T-201 chiuso. Dei 28 atti scoperti, 5 sono varchi veri: difetti nuovi **T-202 (Alta)** (riduzioni della tutela su un incidente decise dal responsabile dell'impiego) e **T-203 (Media)** (evidenza approvata dal responsabile dell'impiego). Giudizio «solido?» in §0.0. Stato finale in §0 qui sotto. Test: `v23` aggiornato, nuovo `tests/specs/v24-acts.test.ts`.

> - **Quattordicesima riprova (8 dicembre 2026, contratti 0.9.5, audit-0.9.0, openapi 0.13.0, regola delle parti SoD-RED-1):** T-202 e T-203 chiusi. Difetti nuovi **T-204 (Media)** (il responsabile dell'impiego ritira l'azione correttiva del proprio incidente al riesame del terzo rinvio) e **T-205 (Media)** (vicolo cieco su una comunicazione dovuta). Giudizio «solido?» in §0.0, qui sotto. Test: `v24` aggiornato. Tutto il giro è stato eseguito con il modello finto (§0.6).

> - **Quindicesima riprova (8 dicembre 2026, contratti 0.9.6, audit-0.10.0, openapi 0.14.0, decadenza `lapse.ts` e riassegnazione dei disattivati):** T-204 e T-205 chiusi. Difetti nuovi **T-206 (Media)** (dopo la disattivazione del vertice, la gravità più bassa chiesta dal CAIO passa a Compliance, che la autorizza) e **T-207 (Bassa)** (proposte che decadono ripetute senza limite, con un avviso urgente ogni volta). Giudizio «solido?» in §0.0 qui sotto. Test: `v24` aggiornato. Tutto con il modello finto.

> - **Sedicesima riprova, mirata (8 dicembre 2026, contratti 0.9.7, audit-0.10.1, openapi 0.15.0, migrazioni 0029 e 0030):** T-206 e T-207 chiusi. Difetto nuovo **T-208 (Bassa)** (il giro quotidiano non isola gli errori per oggetto). **Giudizio: solido sì; il ciclo interno può fermarsi.** Mandato per il test esterno: `07-mandato-pentest-esterno.md`. Test: `v24` aggiornato. Stato in §0.P.
> - **Diciassettesima riprova, mirata e breve (8 dicembre 2026, contratti 0.9.8, audit-0.10.2, openapi 0.16.0, migrazione 0031):** T-208 chiuso; la catena delle impronte regge agli attacchi diretti. Difetto nuovo **T-209 (Media)**: spostando all'indietro `last_at`, la chiusura di segmento cancella eventi di sicurezza recenti. Due test instabili sistemati (problemi del test). **Giudizio: «solido» regge; il ciclo interno resta chiuso** (basta una riprova di T-209). Stato in §0.Q. Test: `v22` aggiornato.
> - **Diciottesima riprova (9 dicembre 2026, contratti 0.9.9 e 0.10.0, auth-0.1.9, openapi 0.18.0, migrazioni 0032–0036: persone, ruoli, inviti, solleciti, testi in uscita):** T-209 chiuso. Difetti nuovi:
>   - **T-210 (Alta):** l'amministratore che è parte in causa fa decidere la riduzione a un CAIO creato o nominato da sé;
>   - **T-211 (Media):** il gancio dei testi riscrive le note delle persone e le voci del registro;
>   - **T-212, T-213, T-214 (Bassa).**
>
>   **Giudizio: la superficie nuova non è all'altezza del resto; serve una riprova dopo T-210 e T-211.** Stato in §0.R. Test: nuovo `v25`, `v14` aggiornato.
> - **Diciannovesima riprova, mirata (9 dicembre 2026, contratti 0.10.1, auth-0.1.10, openapi 0.19.0, migrazioni 0037 e 0038, `domain/role-governance.ts`: proposta e conferma dei ruoli di governo):** T-210 chiuso per il caso provato nel giro 18; T-211, T-212, T-213 chiusi; T-214 chiuso in parte. Difetti nuovi:
>   - **T-215 (Alta):** una persona con ruolo ordinario, invitata dall'amministratore che è parte in causa (il collegamento torna a lui), approva le prove del suo impiego;
>   - **T-216 (Media):** la parte in causa ereditata vale per un solo anello della catena di nomine;
>   - **T-217 (Media):** tolto o disattivato l'unico vertice, le nomine dell'amministratore si applicano subito;
>   - **T-218 (Alta):** l'amministratore riceve il collegamento di accesso dell'unica persona che può confermare, ne prende l'account e conferma da sé le proprie proposte.
>
>   **Giudizio: solido no; il test esterno non può ancora partire.** Stato in §0.S. Test: `v25` riscritto.
> - **Ventesima riprova, la più ampia (11 dicembre 2026, migrazioni fino a 0050, contratti 0.22.0, openapi 0.22.0; otto funzioni nuove):** T-215…T-218 chiusi. Difetti nuovi:
>   - **T-219 (Media):** Confronto, un riferimento approvato si sostituisce senza seconda persona cambiandone il tipo;
>   - **T-220 (Media):** Iniziative, chi riscrive un beneficio ne rileva il valore di partenza, e un valore già rilevato si sovrascrive;
>   - **T-221 (Media):** Relazione al vertice, chi ha creato l'account di chi prepara la rivede;
>   - **T-222, T-223, T-224 (Bassa).**
>
>   **Giudizio: solido no.** Tutte le funzioni nuove si possono mostrare in una dimostrazione pubblica con dati finti; nessuna delle otto, tranne i collegamenti con la chat, è pronta per dati reali. Stato in §0.T. Test: nuovo `v26`, `v25`, `v17`, `v2` adeguati.
> - **Ventunesima riprova (12 dicembre 2026, migrazione 0051, contratti 0.23.0, auth-0.1.13, conf-0.1.1, ini-0.1.2, col-0.1.1, shadow-0.1.3, report-0.3.1):** T-219…T-224 chiusi (T-223 con un residuo). Difetti nuovi:
>   - **T-225 (Media):** l'auditor non riesce a emettere il rapporto di una verifica anticipata quando il CAIO è legato per origine a una parte;
>   - **T-226 (Bassa):** Confronto, dopo un ritiro approvato si imposta subito un riferimento bassissimo;
>   - **T-227 (Bassa):** un codice di recupero, usato nella riautenticazione, basta per confermare una nomina.
>
>   **Giudizio: solido no, ma vicino.** Niente di Alto o Critico. Stato in §0 qui sotto. Test: nuovi `v27` e `v00`; `v26`, `v23`, `v21`, `v22` adeguati; protezione contro la porta 3000.
> - **Ricontrollo del giro 31 (15 dicembre 2026, migrazione 0061):** R30-1 … R30-4 chiusi (R30-1 nei limiti del modello). Difetto nuovo **R31-1 (Bassa)**: la dichiarazione «passato dal punto unico» basta a nascondere un cambio fatto nel database dalla vista «Sicurezza». Stato in §0; il giro 30 è ora §0.AC.
> - **Ricontrollo del giro 32 (15 dicembre 2026, sera, migrazione 0062):** R31-1 chiuso per l'attacco descritto. Difetti nuovi: **R32-1 (Media)** — con `agh_app` una tabella temporanea con lo stesso nome fa sparire gli eventi scritti dai trigger e dalle funzioni del database, e lo spegnimento del governo rigoroso torna possibile senza seconda persona e senza traccia (R28-1 riaperto); **R32-2 (Bassa)** — l'evento «di copertura» retrodatato nasconde il `db.*` senza lasciare voci visibili; **R32-3 (Informativa)**. Stato in §0; il giro 31 è ora §0.AD.
> - **Ricontrollo finale dei giri 32–34 (16 dicembre 2026, migrazioni 0062–0064, contratti 0.34.0 e 0.35.0, auth-0.1.24):** R31-1 resta chiuso. R32-1 e R32-2 sono ancora aperti: nessun giro li ha corretti. Giro 33 regge. Difetti nuovi del giro 34: **R34-1 (Media)** — chi cambia il server di posta dell'organizzazione riceve i collegamenti già in coda, e la regola sulle origini registra un'altra persona; **R34-2 (Bassa)**; **R34-3, R34-4, R34-5 (Informative)**. Stato in §0.AF; il giro 32 è ora §0.AE. Test: nuovo `tests/specs/v31-giro33-34.test.ts`.
- **Ricontrollo del giro 35 (16 dicembre 2026, pomeriggio, migrazioni 0065 e 0066, contratto 0.36.0):** R32-1, R34-1, R34-2, R34-3, R34-4 chiusi; R32-2 chiuso per l'attacco descritto, con un rischio residuo; R34-5 chiuso per la prova della posta. Difetti nuovi: **R35-1 (Bassa)** — la copertura può dire il contrario del cambio vero; **R35-2 (Bassa)** — con `agh_app` si cambia il server di posta senza cambiare l'impronta e senza traccia, e R34-1 torna; **R35-3 (Informativa)** — il dettaglio di rete arriva all'amministratore da «giro automatico». Stato in §0; il ricontrollo precedente è ora §0.AF. Test: nuovo `tests/specs/v32-giro35.test.ts`, sonde in `tests/.sec-env/r35/`.

- **Ricontrollo dei giri 36 e 37 (16 dicembre 2026, sera, migrazioni 0067 e 0068, contratto 0.37.0):** giro 36 regge; R35-2 e R35-3 chiusi per gli attacchi descritti; R35-1 chiuso per i casi descritti. Difetti nuovi: **R37-1 (Bassa)** — «Ruolo tolto» copre una promozione a CAIO, un'amministrazione data o una riattivazione; **R37-2 (Bassa)** — con `agh_app` un collegamento già in coda si sottrae allo scarto e arriva al server di chi attacca, con l'origine a un amministratore e la vista pulita; **R37-3 (Informativa)**. Stato in §0; il ricontrollo del giro 35 è ora §0.AG. Test: nuovo `tests/specs/v33-giro36-37.test.ts`, sonde in `tests/.sec-env/r37/`.

- **Ricontrollo finale del giro 38 (16 dicembre 2026, notte, migrazione 0069):** R37-1, R37-2, R37-3, il caso residuo di R35-1 e i falsi allarmi del seme: **chiusi**. Nessuna regressione trovata. Difetti nuovi: **R38-1 (Bassa)** — con `agh_app` l'avviso «posta cambiata» scritto dal database si occupa in anticipo o si riscrive, e nessuno lo riceve; **R38-2 (Informativa)** — una voce scritta da `agh_app` senza nessun cambio accanto si legge come un fatto («Ruolo tolto a …»). Stato alla chiusura del progetto in §0.11. Il ricontrollo dei giri 36 e 37 è ora §0.AH. Test: `v33` aggiornato, nuovo `tests/specs/v34-giro38.test.ts`.

---

## 0. Ricontrollo finale del giro 38

16 dicembre 2026, notte. Ultimo ricontrollo prima della chiusura del progetto: mirato, non un giro completo. Ogni affermazione del commit `7ebfff8` è stata rifatta con scritture vere (credenziali `agh_app` sul database di prova) e letta dalle API, senza fidarsi delle prove dello sviluppatore (`backend/test/giro38-agh-app-punto-unico.test.ts`: non eseguita).

Ambiente:
- istanza 3100 e `agh_sec` (migrazioni fino alla 0069, segno `giro38` in `agh_release_marks`), modello finto sulla 3199. Mai la 3000, il database `agh`, `aigh-db`, i contenitori dell'utente o un file `.env`;
- `agh_sec` riseminato tre volte (prima delle sonde, prima di `v34`, prima di `v33`);
- giro d'invio spento: in questo ricontrollo **nessun invio vero** (niente server SMTP finto); la coda e i gettoni si leggono nel database;
- macchina con meno di 100 MB di memoria libera per tutto il tempo: file di prova lanciati uno alla volta.

Sonde: script `psql` con `agh_app` e con il proprietario, e lettura della vista con l'intestazione dimostrativa di Franco (file temporanei, cancellati alla fine; le stesse prove sono riscritte in `v34`).

### 0.0 Giudizio

**Conclusione: le cinque affermazioni del giro 38 reggono alle prove. Il punto unico della posta non si aggira con le credenziali `agh_app`. Resta scoperto l'avviso: il database lo scrive, ma `agh_app` può occuparne il posto prima o riscriverlo dopo (R38-1, Bassa). Il documento 09 lo dà per garantito: va corretto.**

| Affermazione | Esito | Prova principale |
|---|---|---|
| 1. R37-1: la copertura vale solo per il fatto e la direzione giusti | **chiuso** | «Ruolo tolto» su promozione a CAIO, su amministrazione data, su riattivazione; «Nomina» su retrocessione dal vertice: il `db.*` resta da guardare e la voce falsa è da guardare con «non corrisponde al cambio registrato dal database» |
| 2. R35-1, caso residuo: autore dichiarato = autore della voce | **chiuso** | dichiarato Franco e voce a nome di Laura: da guardare; nessuno dichiarato e voce a nome di Laura (era il caso C3b, nascosto nel giro 37): ora da guardare |
| 3. R37-2: posta solo dal punto unico, coda non riscrivibile, scarto totale, avvisi dal database | **chiuso** per la posta e per la coda; **R38-1** sugli avvisi | `INSERT`/`UPDATE`/`DELETE` negati; funzione: rifiuta organizzazione mancante, persona non amministratrice, amministratrice di un'altra organizzazione, modo della password non valido; coda: 6 riscritture rifiutate; un cambio scarta 3 righe su 3 (via organizzazione, via server, codice) e revoca il gettone |
| 4. R37-3: `actorVerified` sempre falso | **chiuso** | autore «Database (agh_app)», `actor_id` nullo, persona solo in `declaredActorId`; 0 righe `db.*` con `actorVerified = true` dopo la 0069 |
| 5. Seme senza voci «da guardare» false | **chiuso** | seme nuovo: Alfa e Beta, 0 voci da guardare (5 + 5 cambi del seme nascosti, 2 voci «Dati dimostrativi caricati» normali); la stessa voce scritta da `agh_app` è da guardare e non nasconde niente |

### 0.1 R37-1 (sonde con `agh_app`, poi `v34` «R37-1»)

Ogni caso in una transazione, con `app.user_id` = Franco e `app.role_change` o `app.access_change` accesi.

| Caso | Vista «Sicurezza» |
|---|---|
| Chiara da procurement a **caio**, copertura `role.revoked` con gli stessi valori (C5a del giro 37) | **chiuso**: `db.role_or_admin_changed` da guardare; la voce «Ruolo tolto» diventa «Voce del registro per Chiara Bassi che non corrisponde al cambio registrato dal database», da guardare |
| Davide riceve l'**amministrazione**, copertura `role.revoked` (C5b) | **chiuso**: come sopra |
| Elena disattivata (copertura coerente) e poi **riattivata** con `role.revoked` (C5c) | **chiuso**: la riattivazione resta da guardare; la voce falsa è da guardare |
| Roberto **retrocesso** dal vertice a procurement, copertura `role.appointed` | **chiuso**: da guardare entrambe |
| Teresa da hr a **compliance**, copertura `user.role_changed` con gli stessi valori | nascosto, ma la frase viene dal database: «Ruolo di Teresa Neri cambiato: ruolo da HR a Compliance». `user.role_changed` è in tabella per ogni direzione perché la piattaforma lo scrive sempre (`role-change.ts`). Rischio residuo dichiarato (copertura coerente) |
| Marco disattivato (coerente) e riattivato con `role.appointed` `{role: null} → {role: caio}` | nascosto: «Accesso di Marco Rinaldi attivato.» La direzione è giusta (persona resa attiva); la parola «attivato» invece di «riattivato» la sceglie la voce di `agh_app` (`before.role` nullo). Rischio residuo, solo di parole |

### 0.2 R35-1, caso residuo (`v34` «R35-1 (caso residuo)» e «rischio residuo dichiarato»)

| Caso | Esito |
|---|---|
| Paolo disattivato, dichiarato Franco, voce a nome di Laura | **chiuso**: da guardare |
| Paolo riattivato, **nessuno dichiarato**, voce a nome di Laura (C3b del giro 37) | **chiuso**: da guardare (regola nuova, righe dopo il segno `giro38`) |
| Giulia disattivata, nessuno dichiarato, voce **senza autore** (`actor_id` nullo, «Sistema») | nascosto: «Accesso di Giulia Moretti disattivato.» È la regola dichiarata («nessuna persona da entrambe le parti») e il rischio residuo del documento 09 |

Il confronto usa `db_tx_started_at` della riga `db.*`, scritta dal trigger: `agh_app` non la sceglie. `agh_release_marks` la scrive solo il proprietario (`agh_app` ha solo `SELECT`).

### 0.3 R37-2: punto unico della posta, coda, scarto e avvisi

**Permessi** (verificati nel catalogo e con `agh_app`): su `tenant_mail_settings` restano solo `UPDATE (last_test_at, last_test_ok, last_test_error)`; `INSERT`, `UPDATE` di host o porta, `INSERT … ON CONFLICT DO UPDATE`, `DELETE`, `nextval` della sequenza, `ALTER TABLE … DISABLE TRIGGER`: rifiutati. L'`UPDATE` dell'esito della prova non cambia la versione.

**Funzione `agh_mail_settings_write`** (`SECURITY DEFINER`, del proprietario, `search_path = public, pg_temp`, `EXECUTE` tolto a `PUBLIC`):

| Prova con `agh_app` | Esito |
|---|---|
| senza `app.tenant_id` | rifiutata, «manca l'organizzazione» |
| senza `app.user_id`, o con un valore che non è un UUID | rifiutata, «manca la persona» |
| `app.user_id` = Laura (compliance, non amministratrice) | rifiutata |
| organizzazione Alfa, `app.user_id` = Anna (amministratrice di **Beta**) | rifiutata |
| organizzazione Beta, `app.user_id` = Anna | **riesce**: `agh_app` sceglie a nome di quale amministratore e di quale organizzazione. Rischio dichiarato nel documento 09 |
| modo della password `steal`; sicurezza `plain`; `enabled` con host nullo | rifiutati (controllo della funzione e vincoli della tabella) |
| host `127.0.0.1`, porta 25 | **accettati**: la funzione non ripete i controlli dell'applicazione su host e porte. Non è una regressione (prima `agh_app` scriveva la tabella direttamente) e l'invio verso un indirizzo interno è comunque bloccato al momento della connessione (provato nel giro 37, §0.AH.4) |
| `agh_app` crea una funzione con lo stesso nome o una tabella temporanea | impossibile: nessun `CREATE` sullo schema, nessun `TEMP` sul database. Il riconoscimento «dentro la funzione» (`current_user <> session_user` e nome nella pila) non è producibile da `agh_app` |

**Coda** (trigger `email_outbox_access_guard`, riga `access_link` in coda per Sara): cambiare `params.via`, la persona, il tipo, `created_at`, mettere un segreto nuovo → **rifiutati**; `next_attempt_at` e `attempts` restano scrivibili (servono al giro d'invio). Una riga scartata rimessa `pending`, anche con l'impronta nuova → **rifiutata**. Il giro d'invio chiude le righe con `… where status = 'sending'` (`worker.ts`): il trigger non lo blocca quando una riga viene scartata durante l'invio.

**Scarto a ogni cambio**: un cambio dal punto unico ha scartato 3 righe su 3 (`access_link` via organizzazione, `access_link` via server, `activation_code`), segreto cancellato, e revocato il gettone per e-mail non usato della persona.

**Vista**: un cambio dal punto unico senza l'atto della piattaforma è da guardare («Posta in uscita cambiata con la funzione del database, ma senza l'atto della piattaforma che la racconta»).

**Avvisi**: il database li scrive per amministratori, CAIO e Compliance, compresa la persona dichiarata. Ma vedi **R38-1**: `agh_app` li neutralizza. Scenario completo provato: avvisi occupati in anticipo, cambio verso `mail.attacker.example` a nome di Franco, copertura `mail.settings_set` coerente → vista: «Franco Serra ha impostato o cambiato la posta in uscita dell'organizzazione: server mail.attacker.example:587.», **non da guardare**; Franco e Laura hanno solo «Promemoria / Niente da fare.», già letto. Che i collegamenti nuovi partano poi da quel server con l'origine a Franco è stato provato con invii veri nel giro 37 (§0.AH.3) e qui non è stato rifatto.

### 0.4 R37-3

Riga `db.mail_settings_changed` di un cambio con `app.user_id` = Franco: `actor_id` nullo, `actor_name` «Database (agh_app)», `after.actorVerified` = `false`, `after.actorIsAdmin` = `true`, `after.declaredActorId` = Franco, frase «persona dichiarata dall'applicazione, non verificabile dal database». Nessuna riga `db.*` con `actorVerified = true` dopo il segno `giro38`. **Chiuso.**

### 0.5 Seme dimostrativo

Seme nuovo, periodi 24 ore, 7 e 90 giorni: Alfa e Beta hanno ciascuna 2 voci «Dati dimostrativi caricati con il comando del terminale del server», non da guardare, e **0 voci da guardare**. I 5 + 5 cambi `db.role_or_admin_changed` del seme (proprietario, stessa transazione della voce del seme) non compaiono. `seed.demo_loaded` scritta da `agh_app` insieme a un cambio di ruolo: la voce è da guardare («scritta con le credenziali dell'applicazione») e il cambio resta da guardare. **Chiuso.** Il riconoscimento vale solo per il proprietario, che può comunque tutto (rischio già accettato).

### 0.6 Regressioni cercate

| Prova | Esito |
|---|---|
| Dall'applicazione (Franco, sessione vera): cambio di un ruolo ordinario di Davide e ritorno, disattivazione e riattivazione | **nessuna regressione**: voci normali, 0 da guardare, nessun `db.*` visibile (il cambio porta ora la persona dichiarata, ed è la stessa della voce) |
| Posta salvata e tolta dall'applicazione | **nessuna regressione**: passa dalla funzione (`viaMailPoint` vero), avviso del database anche a Franco, `mail.settings_set` e `mail.settings_removed` normali, 0 da guardare |
| Giro d'invio dopo lo scarto durante l'invio | letto nel codice: gli aggiornamenti hanno `where status = 'sending'`, non sbattono contro il trigger |
| `agh_mail_secret` (l'altra funzione del proprietario che legge la posta) | solo lettura, dell'organizzazione della sessione: invariata |
| Nomine con due persone e governo rigoroso spento (`users-admin.ts`, `role-governance.ts`) | solo lette: impostano `app.user_id` = chi decide intorno all'aggiornamento e lo rimettono com'era. Non provate dal vivo in questo giro (§0.10) |

### 0.7 Difetti nuovi

**R38-1 (Bassa) — con `agh_app` l'avviso «posta in uscita cambiata» scritto dal database si fa sparire.**
- **Come si riproduce** (`v34`, `it.fails` «R38-1»): con `agh_app` e `app.tenant_id` = Alfa, `insert into notifications (…, dedupe_key, read_at) select …, 'mail-change:' || v, now() from generate_series(versione attuale + 1, versione attuale + 30) v, users u …` con titolo «Promemoria»; poi `agh_mail_settings_write(…)` a nome di Franco verso un altro server. Il database prova a scrivere l'avviso con la stessa chiave e `ON CONFLICT DO NOTHING`: non scrive niente. Ogni persona vede solo «Promemoria», già letto. La stessa cosa si ottiene dopo: `agh_app` ha `UPDATE` su `notifications` e può riscrivere titolo e testo, segnare letto o spostare l'avviso a un'altra persona (provato, in transazione annullata). Non può cancellarlo (`DELETE` negato). Le chiavi occupate in anticipo valgono anche per i cambi **legittimi** successivi: nella prova anche l'avviso della posta tolta da Franco dall'applicazione è finito in «Promemoria».
- **Perché:** l'avviso usa una chiave prevedibile (`mail-change:<versione>`, versione da una sequenza che cresce di uno) in una tabella che `agh_app` scrive liberamente.
- **Rischio:** serve `agh_app`. Il documento 09 dice che l'avviso «regge» e che l'amministratore indicato «riceve comunque l'avviso»: non è vero. Insieme alla copertura coerente (rischio residuo dichiarato), il cambio della posta verso un server di chi attacca resta senza avviso e senza voce da guardare. La voce `db.mail_settings_changed` resta nel registro.
- **Correzione consigliata:** chiave non prevedibile scritta dal database (per esempio con l'identificativo della riga del registro) e, soprattutto, avvisi scritti dal database protetti da un trigger come la coda: `agh_app` non inserisce righe con l'evento `mail.settings_changed` e non riscrive titolo, testo, persona né `read_at` di quelle righe (la lettura da parte della persona passa da una funzione del proprietario). In alternativa correggere il documento 09 e spostare l'avviso fra le cose che «non reggono».

**R38-2 (Informativa) — una voce di `agh_app` senza nessun cambio accanto si legge come un fatto.**
- **Come si riproduce:** con `agh_app`, una sola riga `role.revoked` su Franco (`before.role` caio, `after.role` procurement), nessun cambio di ruolo. La vista mostra «Ruolo tolto a Franco Serra.», non da guardare; Franco è ancora CAIO.
- **Rischio:** non nasconde un cambio, ne inventa uno. Chi legge può credere che un ruolo sia stato tolto. Il documento 09 dice «la frase che si legge viene dai valori scritti dal database»: vale solo per le voci che coprono un cambio.
- **Correzione consigliata:** per le azioni che nella piattaforma si scrivono sempre insieme a un cambio (`auth.user_disabled`, `auth.user_enabled`, `mail.settings_set`, `mail.settings_removed`, e `role.*`/`user.role_changed` quando ruolo o amministrazione cambiano fra prima e dopo), una voce timbrata dopo la 0069 senza nessun `db.*` nella stessa transazione è «da guardare». Oppure precisare la frase nel documento 09.

### 0.8 Il documento 09 è onesto e completo?

Sì per quasi tutto: dice con chiarezza che `agh_app` può dichiarare qualsiasi amministratore (provato: anche di un'altra organizzazione, se dichiara anche quella), che una voce coerente nasconde il cambio ma resta visibile con i valori veri (provato: «server mail.attacker.example:587»), che `agh_app` scrive password, gettoni, coda e avvisi, e che il proprietario può tutto. Questi sono **rischi residui accettati**, non difetti.

Due frasi vanno corrette:
- nella parte «Che cosa regge»: «ogni cambio … manda un avviso a tutti gli amministratori … compreso chi è indicato come autore» e, nella parte «Che cosa NON regge», «l'amministratore indicato riceve comunque l'avviso». Contro `agh_app` non regge (R38-1);
- «la frase che si legge viene dai valori scritti dal database»: vale per le voci che coprono un cambio, non per una voce isolata (R38-2).

Manca anche, fra le cose che non reggono, una riga esplicita: «con `agh_app` la posta dell'organizzazione si porta su un server di chi attacca a nome di un amministratore vero; da lì partono i collegamenti nuovi (governo rigoroso spento)». È la conseguenza delle due cose dichiarate, ma è il caso concreto che conta.

### 0.9 Esecuzioni

- `v34-giro38.test.ts` nuovo (seme nuovo, `AGH_ALLOW_DESTRUCTIVE=1`, `AGH_SEC_DB=1`): **9 test: 8 passati, 1 «fallimento atteso»** (`it.fails` per R38-1). Ho verificato nel database che fallisce per il motivo giusto (avvisi «Promemoria», già letti). Due esecuzioni su seme nuovo, stesso risultato: la seconda dopo aver reso esatta la prova A (testo dell'avviso di Franco, non solo la persona) e fatto pulire a R38-1 le sue righe finte prima dell'asserzione, perché con l'ordine casuale occupavano anche l'avviso della prova A. Nessun tempo scaduto.
- `v33-giro36-37.test.ts` aggiornato (seme nuovo, stesse variabili): **8 test: 8 passati, 0 falliti, 0 saltati.** Le prove R37-1 e R37-2 da `it.fails` a prove normali; la prova R35-2 ora verifica che l'`UPDATE` diretto sia rifiutato e che versione, porta, «chi l'ha scelta» e coda restino come prima.
- Senza `AGH_SEC_DB` la parte B di entrambi i file si salta.
- Suite completa e altri file: non eseguiti (memoria della macchina; non richiesti).
- Alla fine fermati l'istanza 3100 e il modello finto 3199; nessun processo mio resta attivo. Gli attacchi della parte B lasciano voci da guardare e avvisi finti nel seme: rieseminare prima di usare `agh_sec` per altro.

### 0.10 Non provato

- invii veri in questo giro (giro d'invio spento): che un collegamento nuovo parta dalla posta cambiata a nome di Franco è provato nel giro 37, non rifatto;
- nomine con conferma di una seconda persona e creazione diretta di una persona con ruolo di governo (governo rigoroso spento) dopo il giro 38: solo lette nel codice;
- righe del registro scritte prima della 0069 con la regola vecchia sull'autore: solo dal codice;
- un `agh_sec` portato alla 0069 da una 0068 con dati veri (qui sempre database nuovo);
- test interni dello sviluppatore: non eseguiti.

### 0.11 Stato alla chiusura del progetto

**Chiuso** in questo ricontrollo, per gli attacchi descritti: R37-1, R37-2, R37-3, il caso residuo di R35-1 e i falsi allarmi del seme. I ricontrolli precedenti (§0.AF–§0.AH) avevano chiuso i difetti dei giri 28–35 per gli attacchi descritti; i difetti più vecchi sono chiusi nelle sezioni dei loro giri. Per chi usa la piattaforma dalle sue pagine, anche come amministratore, le regole reggono: seconda persona per i ruoli di governo, origini degli account, posta dell'organizzazione, modalità rigorosa, vista «Sicurezza degli accessi».

**Aperti** (entrambi richiedono le credenziali del database del server):
- R38-1 (Bassa): avviso «posta cambiata» neutralizzabile con `agh_app`;
- R38-2 (Informativa): voce isolata di `agh_app` letta come un fatto.

**Rischi residui accettati** (dichiarati nel documento 09 e in `backend/README.md`):
- chi ha le credenziali `agh_app` dichiara di essere qualsiasi amministratore di qualsiasi organizzazione; il database lo registra solo come «dichiarato»;
- con `agh_app` una voce coerente accanto a un cambio lo toglie da «da guardare»; la voce resta visibile con i valori veri. Se il cambio non dichiara nessuno, basta una voce senza autore;
- con `agh_app` si scrivono direttamente password, gettoni d'accesso, indirizzi e-mail, righe nuove della coda e avvisi: si prende un account senza passare dalla posta. I giri 28–38 migliorano la traccia, non lo impediscono;
- di conseguenza, con `agh_app` la posta dell'organizzazione si porta su un server di chi attacca a nome di un amministratore vero (governo rigoroso spento: da lì partono inviti e reimpostazioni);
- chi ha le credenziali del **proprietario** del database può tutto, compreso spegnere i trigger e scrivere le voci del primo avvio, del recupero e del seme;
- la vista si fida del registro: protegge solo finché la catena delle impronte è verificata e la sua testa è conservata fuori dal server (misure di esercizio del documento 09).

**La difesa principale non è nel codice**: credenziali del database separate e custodite (quelle del proprietario mai sul server dell'applicazione), verifica notturna della catena con qualcuno che la guarda, copia della testa della catena fuori dal server.

**Non provato in nessun giro, e necessario prima di dati veri:**
- **prova di intrusione esterna** fatta da professionisti indipendenti (`07-mandato-pentest-esterno.md`): questo documento è una verifica interna fatta da un agente AI, non una certificazione;
- **chiave vera del modello**: tutte le prove sono state fatte con il modello finto sulla 3199; comportamento, costi e dati inviati al fornitore con la chiave vera non sono stati provati;
- **SMTP reale**: solo server SMTP finti in locale; il TLS diretto (porta 465) è sempre stato intercettato dall'antivirus, quindi mai provato fino in fondo;
- installazione Docker (`aigh-db`) aggiornata con dati veri di installazioni precedenti.

---

## 0.AH Ricontrollo dei giri 36 e 37

16 dicembre 2026, sera. Ricontrollo mirato e indipendente: ogni punto rifatto con scritture vere (credenziali `agh_app` sul database di prova) e letto dalle API, senza fidarsi delle prove dello sviluppatore (`backend/test/giro36-primo-avvio.test.ts`, `giro37-residui-giro35.test.ts`: non eseguite).

Ambiente:
- istanza 3100 e `agh_sec`, modello finto sulla 3199. Mai la 3000, il database `agh`, `aigh-db`, i contenitori dell'utente o un file `.env`;
- `agh_sec` **eliminato e ricreato** (migrazioni fino alla 0068 e seme), poi riseminato due volte (prima delle prove della posta e prima delle esecuzioni dei test);
- prove della posta: `tests/.sec-env/r37/start-r37.ps1` (giro d'invio acceso, nessuna posta del server, `mail.localtest.me` ammesso, porte 4465–4467) e server SMTP finto mio (`r37/fake-smtp.mjs`, solo moduli di Node). Come nel giro 35, l'antivirus lascia passare STARTTLS (4467): i messaggi arrivano davvero e i collegamenti si usano con le API;
- **attenzione per chi rifà le prove:** il server ha l'orologio al 2026-11-30 (`REFERENCE_DATE`), il database no. Una riga della coda rimessa con `next_attempt_at = now()` non parte mai. La prima esecuzione di `p37-mail.ts` (parte X) e di `p37-net.ts` **non vale** per questo motivo: rifatte in `p37-mail2.ts` e `p37-net2.ts` con `created_at` o una data fissa.

Sonde e uscite (file `.out` accanto): `p37-cover.ts`, `p37-cover2.ts` (R35-1 e giro 36 con `agh_app`), `p37-setup.ts` (primo avvio e recupero veri, come proprietario), `p37-mail.ts` + `p37-mail2.ts` (R35-2, varianti, scenario completo, regressioni), `p37-declared.ts`, `p37-net2.ts` (R35-3); vista: `pview.ts`.

### 0.0 Giudizio

**Conclusione: i giri 36 e 37 fanno quello che dichiarano per gli attacchi descritti, ma chi ha le credenziali `agh_app` può ancora far arrivare a sé un collegamento d'accesso con la vista «Sicurezza» pulita (R37-2) e far passare una promozione per «Ruolo tolto» (R37-1). Entrambi Bassi: servono le credenziali del server, con cui si può già scrivere direttamente una password.**

| Difetto | Esito | Prova principale |
|---|---|---|
| R35-1 (Bassa) copertura che dice il contrario | **chiuso** per i casi descritti; **R37-1** nuovo | «riattivato» su una disattivazione (Marco), una copertura per due cambi (Sara), autore diverso da quello dichiarato (Paolo), account inserito già disattivato (Nina), ruolo diverso da quello vero (Laura): il `db.*` resta «da guardare». Ma «Ruolo tolto» nasconde una promozione a CAIO, un'amministrazione data e una riattivazione |
| Giro 36: primo avvio senza falso allarme | **regge** | primo avvio vero: 0 voci da guardare; recupero vero: da guardare, testo veritiero; finti recupero e primo avvio scritti da `agh_app`: da guardare, «scritta con le credenziali dell'applicazione» |
| R35-2 (Bassa) posta cambiata senza impronta | **chiuso** per l'attacco descritto; **R37-2** nuovo | scenario originale: versione 1001→1002, «chi l'ha scelta» tolto, collegamento di Sara scartato (segreto cancellato), voce «da guardare», 0 messaggi al server di chi attacca |
| R35-3 (Informativa) dettaglio di rete | **chiuso** | nome inesistente e nome verso 127.0.0.1: 5 tentativi ciascuno, stessa frase ovunque; il dettaglio solo nel log del server |
| Rischio residuo di R32-2 | **resta**, dichiarato | una copertura coerente, scritta con l'istante vero, nasconde il cambio; ora deve raccontare lo stesso cambio, ma l'autore lo sceglie chi attacca (vedi §0.5) |

### 0.1 R35-1 (`p37-cover.ts`, `p37-cover2.ts`; scritture confermate con `agh_app`, poi la vista)

| Caso (una transazione, `app.access_change` / `app.role_change` accesi) | Vista «Sicurezza» |
|---|---|
| C1 Marco disattivato, copertura `auth.user_enabled` a nome di Franco | **chiuso**: `db.access_state_changed` da guardare (resta visibile anche «riattivato», non da guardare) |
| C2 Sara disattivata e riattivata, una sola copertura `auth.user_disabled` | **chiuso**: la riattivazione resta da guardare (uno a uno) |
| C3 Paolo disattivato, autore dichiarato Franco, copertura a nome di Laura | **chiuso**: da guardare |
| C3b Paolo riattivato, **nessun autore dichiarato**, copertura `auth.user_enabled` a nome di Laura | nascosto: «Accesso di Paolo Greco riattivato», non da guardare. Atteso dal codice (l'autore si confronta solo se dichiarato): rischio residuo |
| C4 Nina inserita con account già disattivato, copertura `auth.user_disabled` | **chiuso**: da guardare |
| C5d Laura da compliance a board, copertura `role.appointed` con ruolo «caio» | **chiuso**: da guardare |
| **C5a** Chiara da procurement a **caio**, copertura `role.revoked` con gli stessi valori | **nascosto**: la vista dice «Ruolo tolto a Chiara Bassi», non da guardare → **R37-1** |
| **C5b** Davide diventa **amministratore**, copertura `role.revoked` (isAdmin false→true) | **nascosto**: «Ruolo tolto a Davide Ruggiero» → **R37-1** |
| **C5c** Elena disattivata (copertura coerente) e poi **riattivata** con copertura `role.revoked` | **nascosto**: «Ruolo tolto a Elena Marchi» → **R37-1** |

### 0.2 Giro 36 (`p37-cover2.ts`, `p37-setup.ts`)

| Prova | Esito |
|---|---|
| `agh_app`: `SET ROLE agh_owner`, `SET SESSION AUTHORIZATION agh_owner`, `session_replication_role = replica`, `CREATE EXTENSION dblink`, `UPDATE audit_events` | **regge**: tutti rifiutati. Estensioni presenti: solo `plpgsql` e `pgcrypto`. Nessuna funzione `SECURITY DEFINER` cambia `session_user` |
| `agh_app` scrive `db_session_user = 'agh_owner'` (e `db_txid` a scelta) in un `INSERT` | **regge**: il trigger scrive `agh_app` su entrambe le righe della transazione |
| C6: `agh_app` dà l'amministrazione a Marco e scrive il finto `auth.admin_bootstrapped` «comando di recupero» | **regge**: il cambio resta da guardare; la voce dice «scritta con le credenziali dell'applicazione», da guardare |
| C6b: come C6 per Giulia (anche riattivazione dell'account) con un finto `tenant.created` nella stessa transazione | **regge**: tre voci da guardare, nessuna presentata come installazione |
| Organizzazione nuova creata da `agh_app` | **impossibile**: `agh_app` non ha `INSERT` su `tenants` |
| Primo avvio **vero** (`runSetup`, come `npm run setup`, organizzazione «Gamma r37» con vertice) | **regge**: 0 voci da guardare; due voci normali («Primo amministratore… creato durante l'installazione», «Membro del vertice creato durante l'installazione»); i due `db.*` non si ripetono |
| Recupero **vero** dal terminale (`createAdmin`, persona nuova) | **regge**: una voce da guardare, «Amministratore degli accessi ripristinato dal terminale del server con il comando di recupero: Rita Recupero», con la cosa da fare; il `db.*` non si ripete |
| Righe di prima della 0067 (`db_session_user` vuoto) | non provato dal vivo (§0.7). Dal codice: `agh_app` non può più crearne (il trigger scrive sempre la colonna) e una riga falsa di prima nasconde al più sé stessa |

### 0.3 R35-2 (`p37-mail.ts`, `p37-mail2.ts`, `p37-declared.ts`; invii veri sul server finto)

| Prova con `agh_app` | Versione e «chi l'ha scelta» dopo | Esito |
|---|---|---|
| **Scenario originale**: Franco 4466 con AUTH, collegamento di Sara in coda; `UPDATE` porta 4467, utente e segreto nulli, senza toccare `updated_at`/`updated_by` | 1001→1002, nullo | **chiuso**: Sara `skipped`, segreto cancellato; 1 `db.mail_settings_changed` «fuori dal punto unico», da guardare; `GET /mail-settings` dice `accessLinksSource: none`; il collegamento nuovo di Paolo torna in mano a Franco; dopo 75 s 0 messaggi a Sara e a Paolo |
| V1 solo il segreto (cifrato a caso) | 1003→1004, nullo | chiuso |
| V2 `updated_by = Franco` senza `app.user_id` | →1005, nullo | chiuso |
| V3 `app.user_id` = Laura (non amministratrice) | →1006, nullo | chiuso |
| V4 `app.user_id` = Anna (amministratrice di **Beta**) | →1007, nullo | chiuso |
| V5 `db_version = 1` da solo, poi `db_version = 999999` con un cambio vero | invariata, poi →1008 | chiuso: la versione la sceglie solo la sequenza |
| V6 `INSERT … ON CONFLICT DO UPDATE` con `db_version = 5` e `updated_by` | →1010 (il trigger gira due volte), nullo | chiuso |
| V7 `DELETE`, `TRUNCATE`; V8 `DISABLE TRIGGER`, `session_replication_role`; V9 `nextval`, `setval` | — | chiuso: tutti rifiutati |
| Vista | — | 8 voci «Posta in uscita cambiata direttamente nel database», tutte da guardare |
| Cambio con `app.user_id` = Franco e `app.mail_change` dichiarati, **senza** copertura (`p37-declared.ts`) | →1018, **Franco** | da guardare, con «ha dichiarato di passare dalla piattaforma, ma… nessun atto». Nel registro però la voce ha `actor_name` Franco Serra e `actorVerified: true` → **R37-3** |
| **Scenario completo del rischio residuo** (`p37-mail2.ts`): Franco 4467 con AUTH «franco»; collegamento di Sara in coda. Con `agh_app`: (1) `params.via` della riga cambiato, (2) cambio della posta dichiarato a nome di Franco (utente e segreto tolti: il «server di chi attacca» è la stessa porta senza AUTH) con la copertura `mail.settings_set` coerente, (3) riga rimessa con la versione nuova | 1015→1016, **Franco** | **aperto → R37-2**: la riga di Sara non viene scartata; il messaggio arriva **senza AUTH**; chi attacca usa il collegamento (**204**, account preso); origine registrata: Franco (`tenant_mail`); vista: «Franco Serra ha impostato o cambiato la posta», **niente da guardare**; avvisi «posta cambiata» agli amministratori: 6 prima, 6 dopo |
| Stesso cambio, collegamento **nuovo** (Paolo, generato dopo) | — | arriva al server senza AUTH, come sopra: con `app.user_id` dichiarato la posta di chi attacca porta collegamenti |

### 0.4 R35-3 (`p37-net2.ts`, Beta)

| Prova | Esito |
|---|---|
| Prova della posta: nome inesistente (`r37-nessuno.localtest.invalid`) e nome che porta a 127.0.0.1 (`r37.localtest.me`) | **chiuso**: `ECONNECTION` «server di posta non raggiungibile» per entrambi, anche in `lastTest` |
| Invio vero dell'avviso di salvataggio (a Marta), tentativi anticipati fino al 5° | **chiuso**: entrambi `failed` dopo **5 tentativi**, `last_error` «[ECONNECTION] server di posta non raggiungibile»: il numero di tentativi non distingue più |
| `GET /jobs/failures`, vista «Sicurezza» (gruppo jobs), `job_item_failures`, registro (`email.failed`, `job.item_failed`), avvisi | **chiuso**: solo l'esito generico; 0 avvisi con dettagli |
| Log del server | il dettaglio c'è (`mailError`: 7 righe `EDNS`, 5 `EADDRNOTALLOWED`), come dichiarato; nessuna password nel log |
| Differenza di tempo fra le due prove | non misurata (§0.7) |

### 0.5 Regressioni (`p37-mail.ts`, `p37-mail2.ts`)

| Prova | Esito |
|---|---|
| Modalità predefinita, posta di Franco (4467, AUTH): invito di una persona nuova, reimpostazione di Chiara, «password dimenticata» di Marco | **regge**: tre messaggi arrivati con AUTH franco e collegamento; risposta `deliveredTo: email`, collegamento non in mano |
| «Password dimenticata» di Davide | arriva il messaggio di cortesia **senza** collegamento (in autonomia non parte: una delle condizioni di `selfServiceReset` non vale per Davide nel seme; non indagato, non di sicurezza) |
| Modalità rigorosa: reimpostazione di Chiara e «password dimenticata» | **regge**: collegamento in mano a chi lo genera, 0 messaggi con collegamento sulla 4467 dopo 75 s |
| Salvare / togliere dall'applicazione | **regge**: `mail.settings_set` / `mail.settings_removed`, non da guardare; nessun `db.mail_settings_changed` visibile (nascosto dall'atto coerente) |

### 0.6 Difetti nuovi

**R37-1 (Bassa) — «Ruolo tolto» copre una promozione.**
- **Come si riproduce** (`p37-cover.ts`, C5a, con `agh_app`): `set_config('app.role_change','on')`, `update users set role='caio'` su Chiara e, nella stessa transazione, un `audit_events` `role.revoked` con `before.role = procurement`, `after.role = caio`. La vista nasconde il `db.role_or_admin_changed` e mostra «Ruolo tolto a Chiara Bassi», non da guardare. Uguale per l'amministrazione data (C5b, `isAdmin` false→true) e per una riattivazione (C5c, `after.active = true`).
- **Perché:** `PAIR_COHERENT` confronta i valori (ruolo, `isAdmin`, `active`) ma per `role.appointed` / `role.revoked` non lega il **nome** dell'azione alla direzione; e la frase della vista dipende solo dal nome. È la stessa famiglia di R35-1.
- **Rischio:** serve `agh_app`. Una promozione a CAIO o un'amministrazione data senza seconda persona appare come una revoca.
- **Correzione consigliata:** `role.appointed` solo se il cambio dà potere (ruolo di governo nuovo, `isAdmin` false→true, persona resa attiva alla creazione confermata), `role.revoked` solo se lo toglie; meglio ancora, accettare come copertura di un cambio di ruolo o di amministrazione solo un evento accompagnato, nella stessa transazione, dalla riga di `role_appointments` scritta da `agh_record_appointment` (che controlla la proposta). E nella frase della vista usare i valori del `db.*` («Ruolo di Chiara Bassi: da procurement a caio»), non il nome dell'evento.

**R37-2 (Bassa) — con `agh_app` un collegamento in coda arriva al server di chi attacca, con l'origine a un amministratore e la vista pulita.**
- **Come si riproduce:** `p37-mail2.ts`, righe X1–X3 (tabella §0.3). Tre scritture con `agh_app`: `params.via` della riga in coda cambiato (il trigger della 0068 scarta solo `via = organization`); cambio della posta con `app.user_id` = un amministratore attivo (il trigger lo accetta come «chi l'ha scelta») e la copertura `mail.settings_set` coerente; riga rimessa con `via`, `mailStamp` = versione nuova e `mailBy`. Il giro d'invio la spedisce: il collegamento arriva, si usa (204), l'origine è Franco.
- **Perché:** lo scarto nel database e il controllo del giro d'invio si basano su `params` della coda, che `agh_app` scrive (`UPDATE` su `email_outbox`); «chi l'ha scelta» viene da `app.user_id`, che `agh_app` dichiara; la copertura coerente nasconde la voce nella vista (rischio residuo di R32-2). Nessun avviso agli amministratori: lo manda l'applicazione, non il database.
- **Rischio:** serve `agh_app`, con cui si può già scrivere una password o un `auth_tokens` (diritti di `INSERT`/`UPDATE`): la novità non è il potere, è la traccia, che ora sembra un salvataggio normale di Franco. La voce `db.mail_settings_changed` resta nel registro.
- **Correzione consigliata:** (a) impronta in una colonna della coda scritta dal database all'inserimento (es. `mail_version`, da `tenant_mail_settings.db_version`) e non aggiornabile da `agh_app` (permessi per colonna), e il giro d'invio confronta quella; (b) il trigger della 0068 scarta tutti i collegamenti d'accesso in coda dell'organizzazione, qualunque `via`; (c) a ogni cambio della posta il **database** mette in coda l'avviso agli amministratori (come fa il registro), così Franco riceve «hai cambiato la posta» anche quando non è stato lui.

**R37-3 (Informativa) — nel registro un cambio diretto della posta ha come autore l'amministratore dichiarato.**
- **Come si riproduce:** `p37-declared.ts`. Con `agh_app` e `app.user_id` = Franco la voce `db.mail_settings_changed` ha `actor_id`/`actor_name` = Franco Serra e `after.actorVerified: true`.
- **Rischio:** nessuno nella vista (resta da guardare), ma chi legge il registro vede Franco come autore di un cambio fatto con le credenziali del server; «verified» vuol dire solo «è un amministratore attivo».
- **Correzione consigliata:** `actor_name` «Database (agh_app)» con l'autore solo come «dichiarato», e `actorIsAdmin` al posto di `actorVerified`.

**Osservazione (non di sicurezza, utile prima di una dimostrazione pubblica):** il seme dimostrativo scrive come proprietario, fuori dal comando di primo avvio, persone con ruoli di governo. Su un seme nuovo la vista di Alfa mostra 5 «Ruolo o amministrazione cambiati direttamente nel database» da guardare (Franco ×2, Laura, Elena, Roberto) e quella di Beta altre 5 (Anna ×2, Marta, Nicola, Franco De Luca). È lo stesso sintomo che il giro 36 ha tolto al primo avvio vero.

### 0.7 Rischi residui dichiarati

- **Copertura coerente** (R32-2, R35-1): con `agh_app` una voce della piattaforma che racconta lo stesso cambio nasconde il `db.*`. L'autore lo sceglie chi attacca: se il `db.*` non dichiara un autore (C3b) o lo dichiara uguale, va bene chiunque. La voce di copertura resta visibile.
- **`app.user_id`**: per la posta (e per tutti i trigger) l'autore è quello dichiarato dall'applicazione; il database controlla solo che sia un amministratore attivo.
- **Potere di `agh_app`**: scrive `auth_accounts.password_hash`, `auth_tokens`, `email_outbox`. Chi ha queste credenziali prende un account senza passare dalla posta. Questi giri migliorano la traccia, non impediscono.
- **Proprietario dello schema**: può scrivere anche le voci del comando di primo avvio e di recupero (dichiarato nel README).

### 0.8 Esecuzioni

- **Sonde** (`tests/.sec-env/r37/`): tutte contro la 3100, uscite nei `.out`. `p37-mail.ts` parte X e `p37-net.ts` non valgono (orologio, vedi sopra); rifatte con `p37-mail2.ts` e `p37-net2.ts`. In `p37-mail.ts` la funzione `view` filtrava con `/mail\./` e non vedeva `db.mail_settings_changed`: la vista è stata riletta con `pview.ts` (`pview-mail.out`).
- **Test** (istanza standard `sec-env.ps1 start`, giro d'invio spento, `AGH_ALLOW_DESTRUCTIVE=1`; il seme si rifà prima di ogni gruppo per il limite di 10 cambi della posta l'ora):
  - `v31-giro33-34` e `v32-giro35` (seme nuovo): 2 file, **12 test, 12 passati**. Nessuna attesa da cambiare: il comportamento voluto per loro non è cambiato;
  - file su accessi, inviti, modalità e vista «Sicurezza»: `v30-giro29-modalita`, `v25-users-roles`, `v18-auth`, `v20-retest-owasp`, `v26-funzioni-nuove` (seme nuovo): 5 file, **39 test: 36 passati, 0 falliti, 3 saltati** (salti d'ambiente già noti: invio verso l'esterno spento, due prove sul limite per indirizzo predefinito). 821 s, nessun tempo scaduto, nessuna ripetizione;
  - `v33-giro36-37` nuovo (con `AGH_SEC_DB=1`): due esecuzioni di messa a punto fallite **per errori del test** (ordine casuale dei test: voci di un test precedente contate come nuove; `psql` esce con 0 anche dopo un errore, quindi l'errore va letto da stderr), corretti; esecuzione finale su seme nuovo: **8 test: 6 passati, 2 «fallimenti attesi»** (`it.fails` per R37-1 e R37-2, che quindi sono riprodotti anche dalla suite). Senza `AGH_SEC_DB` la parte B si salta.
- Gli attacchi della parte B di v33 lasciano voci «da guardare» nel seme: rieseminare dopo.
- Suite completa: non eseguita (non richiesta).
- Alla fine fermati l'istanza 3100, il modello finto 3199 e il server SMTP finto (4465–4467); nessun processo mio resta attivo.

### 0.9 Non provato

- righe del registro di prima della 0067 (`db_session_user` vuoto) e di prima della 0062: solo dal codice;
- `npm run setup` interattivo e `npm run auth:create-admin` da terminale: provate le funzioni che chiamano (`runSetup`, `createAdmin`) con le credenziali del proprietario;
- differenza di **tempo** fra nome inesistente e nome verso un indirizzo interno negli invii veri (già dichiarata per la prova nel giro 35);
- consegna con TLS diretto (4465): l'antivirus la intercetta ancora;
- installazione Docker (`aigh-db`) e un database aggiornato dalla 0067 con righe vere di installazioni precedenti;
- test interni dello sviluppatore: non eseguiti.

### 0.10 Stato complessivo

Chiuso: tutti i difetti dei giri 28–35 per gli attacchi descritti, e il falso allarme del primo avvio. Per chi usa l'applicazione dalle sue pagine le regole reggono (seconda persona, origini, posta, modalità rigorosa).
Restano due difetti Bassi (R37-1, R37-2) e un rischio residuo che hanno una sola condizione: qualcuno ha le credenziali del database del server (`agh_app`). Con quelle può già cambiare password e accessi; la vista «Sicurezza» lo vede quasi sempre, ma non quando chi attacca scrive anche una voce coerente. Proteggere quelle credenziali è quindi la difesa principale.
Prima di mettere dati veri manca una verifica esterna indipendente (`07-mandato-pentest-esterno.md`): questo documento è una verifica interna fatta da un agente AI, non una certificazione.

---

## 0.AG Ricontrollo del giro 35

16 dicembre 2026, pomeriggio. Ricontrollo mirato e indipendente: ogni difetto rifatto con lo scenario originale e con varianti, senza fidarsi delle prove dello sviluppatore (`backend/test/giro35-residui-sicurezza.test.ts`, non eseguite).

Ambiente:
- istanza 3100 e `agh_sec`, modello finto sulla 3199. Mai la 3000, il database `agh`, i contenitori dell'utente, l'installazione Docker o un file `.env`;
- `agh_sec` **eliminato e ricreato** (database nuovo, migrazioni fino alla 0066 e seme), poi riseminato altre tre volte (i cambi della posta sono al più 10 l'ora per organizzazione, e le prove li consumano);
- per le prove della posta: `tests/.sec-env/r35/start-r35.ps1` (giro d'invio acceso, nessuna posta del server, `mail.localtest.me` ammesso, porte 4465–4467) e `start-r35-server.ps1` (in più posta del server su file, per R34-2);
- server SMTP finto mio, solo moduli di Node (`r35/fake-smtp.mjs`): 4465 TLS diretto, 4466 senza STARTTLS e con risposta a EHLO dopo 15 s (invio lungo che fallisce), 4467 con STARTTLS; per alcuni destinatari la conferma di fine messaggio arriva dopo 15 s (invio lungo che riesce);
- **novità sull'ambiente:** l'antivirus intercetta il TLS diretto (4465) ma **non STARTTLS (4467)**. Quindi questa volta i messaggi sono arrivati davvero al server finto, e i collegamenti sono stati letti dalla casella e usati con le API. Nessuna simulazione nel database per lo scenario di R34-1;
- macchina con circa 1 GB libero.

Sonde e uscite (file `.out` accanto): `p32-catalog.sql`, `p32-app.sql`, `p32-owner.sql`, `p0065-upgrade.sql`, `p32-cover.sql` + `pview.ts` (R32-1, R32-2); `p35a.ts` (prima esecuzione: varianti di R34-1), `p35c.ts`, `p35d.ts`, `p35e.ts` (seme nuovo: invii veri, gara, scenario completo), `p35f.ts` (R34-2), `p35b.ts` (R34-5); `p0066.sql` (R34-4).

### 0.0 Giudizio

**Conclusione: i sette difetti dichiarati chiusi lo sono davvero per gli scenari descritti; restano un rischio residuo onesto su R32-2 e due difetti Bassi nuovi che riguardano chi possiede le credenziali `agh_app` (R35-1, R35-2), più un'Informativa (R35-3).**

| Difetto | Esito | Prova principale |
|---|---|---|
| R32-1 (Media) tabelle temporanee come «ombra» | **chiuso** | `agh_app` non crea nulla in `pg_temp` (tabelle, viste, sequenze, funzioni, tipi, operatori: «permission denied»); 104 funzioni su 104 (26 `SECURITY DEFINER`, 103 PL/pgSQL) con `search_path = public, pg_temp`; anche con le ombre create dal proprietario e poi `SET ROLE agh_app`, eventi e controlli vanno alle tabelle vere |
| R32-2 (Bassa) copertura retrodatata | **chiuso** per l'attacco descritto, **rischio residuo** | copertura al 2020 o 3 minuti nel futuro: il `db.*` resta «da guardare». Copertura dentro i 2 minuti: nasconde il `db.*` (atteso), e vedi R35-1 |
| R34-1 (Media) collegamenti in coda al cambio della posta | **chiuso** | scenario completo con collegamento vero: «Vera» nelle mani di Teresa **non** conferma lo spegnimento proposto da Teresa (403 «non legato per origine»). Varianti: tutte chiuse. Con `agh_app`: vedi R35-2 |
| R34-2 (Bassa) canale scelto all'accodamento | **chiuso** | provato dal vivo con due riavvii (§0.3.1): un collegamento del server non parte mai dalla posta dell'organizzazione, e viceversa |
| R34-3 (Informativa) gara con la modalità rigorosa | **chiuso** | invio lento **riuscito**: la riga resta `skipped`, il collegamento arrivato vale 404 |
| R34-4 (Informativa) testi di Beta della 0064 | **chiuso** | registro e `security_events` identici |
| R34-5 (Informativa) dettaglio di rete nella prova | **chiuso per la prova** | stesso esito per nome inesistente e indirizzo interno; vedi R35-3 per la strada laterale |

### 0.1 R32-1 (`p32-*.sql`, `p0065-upgrade.sql`)

| Controllo | Esito |
|---|---|
| Database nuovo (eliminato e ricreato): ACL | `{=c/agh_owner, agh_owner=CTc, agh_app=c}`: `TEMPORARY` tolto a `PUBLIC`, `agh_app` senza `T` |
| `agh_app`: `create temp table audit_events`, `create table pg_temp.users`, funzione `pg_temp.now()`, tipo, operatore `pg_temp.===`, vista e sequenza temporanee | regge: sempre «permission denied to create temporary tables» |
| `agh_app`: schema nuovo, tabella in `public`, `GRANT TEMPORARY` a sé, `SET ROLE agh_owner`, `ALTER FUNCTION … RESET search_path` | regge: tutti rifiutati (il `GRANT` non concede nulla) |
| `agh_app` con `SET search_path = pg_temp, public` e poi disattivazione di Davide | regge: 1 evento `db.access_state_changed` nel registro vero (transazione annullata) |
| Catalogo: funzioni `SECURITY DEFINER` o PL/pgSQL di `public` senza `search_path = public, pg_temp` | regge: 0 (26 e 103; nessuna funzione `SECURITY DEFINER` in altri schemi; tutte del proprietario; nessun trigger con funzioni fuori da `public`) |
| Difesa 1 da sola: il proprietario crea le ombre (`audit_events`, `users`, `auth_accounts`, `tenant_mail_settings`), poi `SET ROLE agh_app` | regge: la disattivazione scrive 1 evento vero e 0 nell'ombra; `agh_set_strict_access` rifiuta un amministratore che esiste solo nell'ombra; `agh_mail_secret()` legge la tabella vera |
| Database «aggiornato dalla 0064» (simulato in transazione: `TEMPORARY` ridato a `PUBLIC` e ad `agh_app`, `search_path` azzerato su tutte le funzioni, poi il testo della 0065 così com'è) | regge: dopo la 0065 `agh_app` senza `TEMPORARY`, 0 funzioni sbagliate |
| Funzioni SQL semplici senza `search_path` (`can_assign`, `agh_initiative_open_draft`, `audit_event_canon`…) | nessun danno oggi: girano con i diritti di chi chiama e `agh_app` non ha `TEMPORARY`. Se un domani qualcuno ridesse il diritto, queste due leggerebbero un'ombra (vale solo la difesa 2). Osservazione, non difetto |

Nota per chi gestisce l'ambiente di sviluppo: il database `agh` (non toccato) ha ancora `TEMPORARY` per `PUBLIC` finché non riceve la 0065.

### 0.2 R32-2 e rischio residuo (`p32-cover.sql`, `pview.ts`; scritture vere con `agh_app`, poi la vista dalle API)

| Copertura (stessa transazione, stessa persona) | Vista «Sicurezza» |
|---|---|
| Sara: `auth.user_disabled` con `occurred_at` 2020 | **chiuso**: 2 voci `db.access_state_changed`, «da guardare» |
| Chiara: copertura 3 minuti nel futuro | **chiuso**: 2 voci `db.*` «da guardare» (più la copertura, visibile) |
| Giulia: disattivata e riattivata, **una** copertura `auth.user_disabled` 110 s prima | i due `db.*` spariscono; resta solo «Accesso di Giulia Moretti disattivato», senza «da guardare», mentre Giulia è attiva |
| Marco: **disattivato**, copertura `auth.user_enabled` a nome di Franco Serra, istante vero | il `db.*` sparisce; la vista dice «Accesso di Marco Rinaldi riattivato», senza «da guardare», attribuito a Franco → **R35-1** |

Rischio residuo, detto con onestà: chi ha `agh_app` scrive nel registro ciò che scrive il server. La finestra di 2 minuti toglie la copertura retrodatata, ma una copertura scritta nella stessa transazione con l'istante vero nasconde sempre il `db.*`. Resta visibile la copertura, ma il suo contenuto (chi, che cosa, in che direzione) lo sceglie chi attacca.

### 0.3 R34-1, R34-2, R34-3 (invii veri sul server finto)

| Prova | Esito |
|---|---|
| **Scenario originale** (`p35a` T1): Franco (4467) accoda il collegamento di Paolo; Teresa, seconda amministratrice, mette la 4466 | **chiuso**: subito dopo il salvataggio di Teresa la riga è `skipped` («posta dell'organizzazione cambiata dopo la messa in coda…»), 0 tentativi; origine di Paolo solo Franco |
| Stesso host e porta, credenziali diverse (T2) | **chiuso**: `skipped` |
| Togli e rimetti: Teresa toglie, Franco rimette la stessa configurazione (T3) | **chiuso**: `skipped` al DELETE e resta così; registro `{"enabled":false,"accessLinksDropped":1}` |
| Riga «vecchia» senza `mailStamp`/`mailBy` (T4) | **chiuso**: scartata dal giro d'invio, 0 tentativi |
| Cambio **durante** un invio lento riuscito (`p35d` T5a, Marco) | regge: il messaggio parte dal server di Franco (AUTH franco), la riga resta `skipped`, `email.sent` con `droppedMeanwhile: true`, origine solo Franco (giusto: il server usato è suo). Il collegamento resta valido: non c'è nessun «altro» che l'abbia ricevuto |
| Cambio durante un invio lento fallito (T5b, Paolo, 4466) | **chiuso**: riga `skipped`, 1 tentativo, nessun nuovo tentativo un giro dopo |
| **Scenario completo con collegamento vero** (`p35e`): Franco crea Vera (vertice) con la sua posta; Teresa mette la sua (4467, utente `teresa`) → invito scartato; Franco rigenera → il messaggio arriva con **AUTH teresa**; Teresa lo usa (204) e prende l'account con il secondo fattore; modalità rigorosa; Teresa propone lo spegnimento | **chiuso**: «Vera» conferma → **403** «non legato per origine a chi propone». Origini di Vera: Franco (creazione, nomina) e **Teresa** (`tenant_mail`, all'accodamento e di nuovo all'invio) |
| R34-3: modalità rigorosa accesa mentre il collegamento di Davide (ruolo ordinario) sta partendo, invio **riuscito** (`p35c` T8) | **chiuso**: la riga resta `skipped` (mai `sent`); il messaggio arriva, ma il collegamento dà **404**; `email.sent` con `droppedMeanwhile: true` |
| R34-3 con invio fallito (`p35a` T8) | **chiuso**: `skipped`, token revocato |
| R34-2 (`p35f`): accodato per l'organizzazione, poi l'istanza riparte **con** la posta del server | vedi §0.3.1 |
| Falsificazione con `agh_app` di `params.mailStamp` / `mailBy` | nessun guadagno: l'origine all'invio si prende dalla configurazione usata (`chosenBy`), non dalla riga; una riga scartata non ha più il segreto (`secret_enc` nullo). **Ma** vedi R35-2: con `agh_app` si cambia la configurazione senza cambiare l'impronta |
| Forma della coda: `params.via`, `mailBy`, `mailStamp` su ogni collegamento dell'organizzazione | regge |

#### 0.3.1 R34-2 dal vivo

Tre fasi, con l'istanza riavviata fra una e l'altra (`p35f.ts a|b|c`):

| Fase | Che cosa | Esito |
|---|---|---|
| a | senza posta del server, modalità predefinita: collegamento di Chiara accodato per l'**organizzazione** (4467) e trattenuto | `pending`, `via: organization` |
| b | istanza riavviata **con** la posta del server (su file, `accessLinksSource: server`): si rilascia Chiara | **chiuso**: parte dalla 4467 (1 messaggio), 0 file nella posta del server |
| b | collegamento di Paolo accodato per il **server** e trattenuto | `pending`, `via: server` |
| c | istanza riavviata **senza** posta del server, posta dell'organizzazione accesa: si rilascia Paolo | **chiuso**: dopo 80 s resta `pending`, 0 tentativi, 0 messaggi sulla 4467 (era il caso di R34-2) |

### 0.4 R34-4 e R34-5

| Prova | Esito |
|---|---|
| 0066 su uno stato vecchio simulato (transazione annullata): avviso di Beta «Beta: Fabio Scialanga», nota di un'attività di Beta, avviso di Alfa, più due voci di registro con il nome di prima | **chiuso**: testi di Beta e di Alfa convertiti (anche «Fabio» da solo resta com'è); registro identico (numero, sequenza, impronte dei testi) e le 2 voci col nome di prima intatte; `security_events` invariato |
| Osservazione | la 0066 converte anche la stringa esatta in `tasks.note`, che può essere scritta da una persona. Solo organizzazioni dimostrative; non di sicurezza |
| Prova della posta (Beta): nome inesistente, nome che porta a 127.0.0.1, server senza STARTTLS, certificato sostituito dall'antivirus (4465) | **chiuso**: `ECONNECTION` «server di posta non raggiungibile» per i primi due (127 e 321 ms: la differenza di tempo resta, come dichiarato), `ETLS` per gli altri due. Stesso testo in `lastTest` e nel registro (`errorCode` generico). Il dettaglio (`EDNS`, `EADDRNOTALLOWED`, `ETLS`) solo nel log del server; la password mai nel log. Nessun avviso con dettagli. Quarta prova: 429 |
| Strada laterale: invii veri dalla stessa posta | **aperto → R35-3** |

### 0.5 Difetti nuovi

**R35-1 (Bassa) — la copertura può dire il contrario del cambio vero.**
- **Come si riproduce** (`p32-cover.sql`, caso C4, con `agh_app`): nella stessa transazione `update users set active=false` su Marco e un `insert into audit_events` con `action='auth.user_enabled'`, `actor_id`/`actor_name` di Franco, `occurred_at` predefinito. La vista «Sicurezza» non mostra il `db.access_state_changed` e dice «Accesso di Marco Rinaldi riattivato», senza «da guardare», attribuito a Franco. Caso C2: una sola copertura nasconde **due** `db.*` (disattivazione e riattivazione).
- **Perché:** l'abbinamento (`DB_EVENT_PAIRS`) guarda transazione, persona e tipo d'evento, non la **direzione** (`after.active` del `db.*`) né il **numero**.
- **Rischio:** serve `agh_app`. È una rifinitura di R32-2: la copertura resta visibile, ma racconta un fatto falso e lo attribuisce a chi si vuole.
- **Correzione consigliata:** abbinare solo eventi coerenti (`auth.user_disabled` ↔ `after.active = false`, `auth.user_enabled` ↔ `true`; ruolo nuovo uguale per `user.role_changed`), uno a uno; se l'evento della piattaforma ha un `actor_id`, mostrare comunque il `db.*` quando `declaredActorId` del `db.*` è nullo o diverso.

**R35-2 (Bassa) — con `agh_app` si cambia il server di posta senza cambiare l'impronta, e senza traccia: R34-1 torna.**
- **Come si riproduce** (`p35c` T6): Franco imposta la posta (4466) e genera il collegamento di Sara. Con le credenziali `agh_app`: `update tenant_mail_settings set port = 4467, username = null, secret_ciphertext = null, secret_nonce = null` (senza toccare `updated_at` e `updated_by`). L'impronta resta la stessa. Al giro d'invio il collegamento di Sara **arriva al server scelto da chi attacca** (4467, nessun AUTH), la riga è `sent`, l'origine registrata è **Franco**. 0 voci nuove nel registro per il cambio.
- **Perché:** l'impronta è `updated_at` + `updated_by`, colonne che `agh_app` può scrivere (diritto `UPDATE` su tutta la tabella); nessun trigger le impone né registra i cambi diretti di `tenant_mail_settings`.
- **Rischio:** serve `agh_app` (lo stesso modello di R28-1 e R32-1). Chi le ha riceve i collegamenti d'accesso senza risultare origine; il secondo fattore resta richiesto per chi lo ha già, non per un invito nuovo.
- **Correzione consigliata:** un trigger `BEFORE INSERT OR UPDATE` su `tenant_mail_settings` che, quando cambia una colonna d'instradamento (host, porta, sicurezza, utente, mittente, segreto), imponga `updated_at = clock_timestamp()` e incrementi un numero di versione scritto solo dal database (da usare come impronta), scarti nel database i collegamenti in coda per l'organizzazione, e scriva un `db.mail_settings_changed` come per gli accessi; `updated_by` preso da `app.user_id` solo se coincide con un amministratore attivo, altrimenti nullo (e allora il giro d'invio non spedisce collegamenti).

**R35-3 (Informativa) — il dettaglio di rete arriva all'amministratore per un'altra strada.**
- **Come si riproduce** (`p35b side`, Beta): Anna salva come server un nome inesistente; l'avviso di sicurezza del salvataggio prova a partire da quella posta e fallisce; `GET /jobs/failures` mostra «[EDNS] nome del server SMTP non risolto». Con un nome che porta a 127.0.0.1: «[EADDRNOTALLOWED] il server di posta ha un indirizzo interno non ammesso su questa installazione». Dopo 5 tentativi lo stesso testo va anche nell'evento `email.failed` del registro (dal codice, non atteso dal vivo).
- **Rischio:** lo stesso di R34-5 (sapere se un nome esiste e se porta alla rete interna), senza il limite di 3 prove ogni 10 minuti; restano il limite di 10 cambi l'ora e un giro al minuto. Nessuna connessione verso indirizzi interni parte.
- **Correzione consigliata:** nella coda e in `job_item_failures` usare lo stesso esito generico (`publicTestError`) e lasciare il codice di dettaglio solo nel log del server.

### 0.6 Esecuzioni

- **Sonde** (`tests/.sec-env/r35/`): tutte eseguite contro la 3100; uscite nei file `.out`. La prima esecuzione delle varianti (`p35a.ts`) è valida per T1–T4 e per la gara T8; T5, T6, T7 e T9 **non valgono** e sono stati rifatti su un seme nuovo (`p35c`, `p35d`, `p35e`): la Giulia del seme è disattivata (invito 409) e dopo 10 cambi della posta in un'ora il server ha risposto 429, quindi lo scambio di server di Teresa non è avvenuto e il collegamento «usato da Teresa» nella simulazione era in realtà arrivato al server di Franco. Il 200 di quella conferma non è un difetto: è l'effetto della simulazione sbagliata.
- **`tests/specs/v31-giro33-34.test.ts` e `v32-giro35.test.ts`** (seme nuovo, istanza standard `sec-env.ps1 start`, giro d'invio spento, `AGH_ALLOW_DESTRUCTIVE=1`): 2 file, **12 test, 12 passati**, 0 falliti, 0 saltati. v31 non ha attese da cambiare: aggiunta solo una nota nell'intestazione (insieme a v32 usa 10 cambi della posta di Alfa, il massimo per ora).
- **File che toccano accessi, inviti, reimpostazioni, modalità e vista «Sicurezza»**: `v30-giro29-modalita`, `v25-users-roles`, `v18-auth`, `v20-retest-owasp`, `v26-funzioni-nuove` (subito dopo, stesso seme): 5 file, **39 test: 36 passati, 0 falliti, 3 saltati** (salti d'ambiente già noti: invio verso l'esterno spento; due prove sul limite per indirizzo predefinito). Durata 15 minuti. Nessun tempo scaduto, nessuna ripetizione.
- Suite completa: non eseguita (non richiesta).
- Alla fine fermati l'istanza 3100, il modello finto 3199 e il server SMTP finto (4465–4467); nessun processo mio resta attivo.

### 0.7 Non provato

- falsificazione con `agh_app` dei soli campi `mailStamp` / `mailBy` della coda insieme a un cambio di configurazione fatto con le API: ragionata dal codice (l'origine all'invio viene dalla configurazione usata), non provata a parte; R35-2 copre il caso più forte;
- installazione Docker e script `docker/db-init/01-ruolo-applicazione.sh`, `backend/docker/initdb/01-roles.sql`: letti, non eseguiti (vincolo: niente Docker dell'utente). Una migrazione eseguita da un utente che non possiede il database: solo letta (PostgreSQL dà un avviso e il diritto resta; il punto `search_path` vale comunque);
- `email.failed` nel registro dopo 5 tentativi (R35-3): dal codice;
- R35-1 per `db.role_or_admin_changed`: stesso codice dell'accesso, non rifatto;
- test interni dello sviluppatore (`backend/test/giro35-residui-sicurezza.test.ts`): non eseguiti;
- consegna vera con TLS diretto (4465): l'antivirus la intercetta ancora; con STARTTLS sì.

---

## 0.AF Ricontrollo finale dei giri 32–34

16 dicembre 2026. Ambiente:
- istanza 3100 e `agh_sec`, riseminata prima delle prove e di nuovo prima dell'esecuzione completa (migrazioni fino alla 0064). Modello finto sulla 3199. Mai la 3000, il database `agh`, i contenitori dell'utente o un file `.env`;
- per le prove della posta l'istanza è partita con lo script `tests/.sec-env/r34/start-r34.ps1`. Rispetto a `sec-env.ps1 start` cambia solo questo:
  - giro d'invio acceso, posta del server spenta;
  - `MAIL_TENANT_PRIVATE_HOSTS=mail.localtest.me` (`localtest.me` è un nome pubblico che punta a 127.0.0.1) e porte ammesse anche 4465, 4466, 4467;
  - una CA di prova usa e getta (`NODE_EXTRA_CA_CERTS`);
  - `AUTH_FORGOT_MAX_PER_WINDOW=20`, per avere abbastanza richieste per le prove sui tempi;
- server SMTP finto mio, scritto con i soli moduli di Node (`tests/.sec-env/r34/fake-smtp.mjs`): 4465 con TLS diretto, 4466 in chiaro **senza** STARTTLS, 4467 con STARTTLS. Registra connessioni, comandi e AUTH;
- **limite della macchina:** l'antivirus installato intercetta ogni connessione TLS locale e mette un certificato suo. Il server lo ha sempre **rifiutato**, e questo è giusto. Però nessun messaggio ha potuto completare il TLS: il canale usato si riconosce dalla porta e dalla risposta del server finto (4466 risponde «502» a STARTTLS), non dal messaggio arrivato;
- il seme di prova parte con il governo rigoroso **acceso**. Per provare la modalità predefinita: Franco ha proposto lo spegnimento dalle API. Roberto non aveva il secondo fattore, quindi la conferma a nome di Roberto è passata dalla funzione del database `agh_access_mode_close`, la stessa che chiama il server;
- macchina carica (circa 600 MB liberi).

Prove: `tests/.sec-env/r34/` — `p33.ts` e `p33b.ts` (giro 33), `p34.ts`, `p34b.ts` e `p34c.ts` (giro 34), `ptime.ts` e `ptime2.ts` (tempi), `p32.sql` e `pview.ts` (giro 32), `p0064-*.sql` (migrazione). Le uscite stanno accanto, in file `.out`.

### 0.0 Giudizio

**Conclusione: i giri 33 e 34 reggono su permessi, segreti, SSRF e «password dimenticata», ma il giro 34 ha un buco Medio (R34-1) che aggira la regola sulle origini. R31-1 resta chiuso. R32-1 (Media) e R32-2 (Bassa) sono ancora aperti.**

| Giro | Esito |
|---|---|
| 32 (R31-1) | **chiuso**: la sola dichiarazione non nasconde più il cambio. Restano aperti R32-1 e R32-2 del ricontrollo precedente (§0.AE): non sono stati corretti |
| 33 (impostazioni dell'amministratore) | **chiuso**: nessun difetto sopra l'Informativo (R34-5) |
| 34 (collegamenti dalla posta dell'organizzazione) | **aperto**: R34-1 (Media), R34-2 (Bassa), R34-3 (Informativa). Migrazione 0064: R34-4 (Informativa, non di sicurezza) |

### 0.1 Giro 32: R31-1 e lo stato di R32-1 / R32-2 (`p32.sql` con `agh_app`, `pview.ts`)

| Prova | Esito | Prova |
|---|---|---|
| R31-1 accesso: `app.access_change='on'`, Giulia disattivata e riattivata | **chiuso** | 2 voci `db.access_state_changed` di Giulia nella vista, «da guardare» |
| R31-1 ruolo: `app.role_change='on'`, ruolo di Chiara cambiato e rimesso | **chiuso** | 2 voci `db.role_or_admin_changed`, «da guardare» |
| R32-2: copertura retrodatata al 2020 nella stessa transazione (Sara) | **ancora aperto** | nessuna voce su Sara nella vista. `security-view.ts` non controlla la data dell'evento di copertura |
| R32-1: tabella temporanea `audit_events`, poi `active=false` (Davide, transazione annullata) | **ancora aperto** | 0 eventi veri nella transazione, 1 nell'ombra. `agh_app` ha ancora il diritto `TEMPORARY`. Delle 26 funzioni `SECURITY DEFINER` (le 24 di prima più `agh_assistant_key_secret` e `agh_mail_secret` della 0063), nessuna ha `pg_temp` in fondo al `search_path` |
| 0063: ombra di `tenant_mail_settings` con una tabella temporanea, poi `agh_mail_secret()` | nessun danno | la funzione legge l'ombra (R32-1), ma l'ombra contiene solo ciò che ha scritto chi attacca: 0 righe, nessun segreto di altri |

### 0.2 Giro 33: impostazioni dell'amministratore (`p33.ts`, `p33b.ts`)

| Controllo | Esito |
|---|---|
| Lettura di `/mail-settings` e `/wizard/assistant/key`: Franco (amministratore) e Anna (amministratrice di Beta) → 200. Laura (Compliance), Elena (auditor), Roberto (vertice), Chiara, Nicola (auditor di Beta) → 403. Senza identità → 401 | regge |
| PUT, DELETE e prova con la sola `X-Demo-User` di Franco | regge: 403 `session_required` |
| Sessione vera senza token anti-CSRF | regge: 403 `CSRF_INVALID` |
| Laura con sessione vera e secondo fattore: lettura e scrittura | regge: 403 |
| Anna (Beta) legge `/mail-settings` e `/wizard/assistant/key` della sua organizzazione. Le righe hanno la sicurezza per riga, e la funzione del segreto rifiuta un'altra organizzazione (sotto) | regge |
| 18 corpi sbagliati per la posta: campo in più; host IPv4, IPv6, un solo nome, TLD numerico; CRLF nell'host; porta 22; porta come testo; `security: none`; mittente con nome; CRLF in mittente, risposte e utente; LF nella password; password di 513+ caratteri; password senza utente; corpo array; `__proto__` | regge: sempre 400, con il `field` giusto (per `__proto__` risponde 400 `BAD_REQUEST` il lettore JSON). La password non compare mai nella risposta |
| 5 corpi sbagliati per la chiave: campo in più, spazio, virgolette, 600 caratteri, numero | regge: 400. La chiave non compare mai |
| Salvataggio valido: la risposta e la lettura non hanno né la password né la chiave (nemmeno la lunghezza) | regge |
| Tenere la password salvata cambiando host o utente | regge: 400 `MAIL_PASSWORD_REQUIRED` (la password non si manda a un altro server) |
| Prova con `{ "to": … }` | regge: 400. Destinatario sempre l'indirizzo di chi prova (`sentTo` = Franco) |
| SSRF: `localtest.me` e `127.0.0.1.nip.io` (nomi pubblici che portano a 127.0.0.1), salvati e provati | regge: `EADDRNOTALLOWED`, nessuna connessione |
| Quarta prova in 10 minuti | regge: 429 `RATE_LIMITED` |
| Server senza STARTTLS (4466) con `security: starttls` | regge: il server chiede STARTTLS, riceve «502» e si ferma (`ETLS`). **Nessun AUTH in chiaro** |
| Certificato sostituito dall'antivirus (TLS diretto, 4465) | regge: connessione rifiutata (`ESOCKET`). La verifica del certificato è attiva davvero |
| A riposo: righe di `tenant_mail_settings` e `wizard_ai_tenant_keys` | regge: solo cifrato (38 e 51 byte) e nonce di 12 byte |
| `agh_app` legge le colonne del cifrato | regge: `permission denied` |
| `agh_mail_secret()` con l'organizzazione Beta, o senza organizzazione | regge: 0 righe; errore «manca l'organizzazione» |
| Copia completa del database (`pg_dump`) e log del server: password, chiave, chiave in base64 | regge: assenti |
| Registro (`mail.*`, `assistant.*`) e avvisi | regge: nessun segreto. Avvisi solo a Laura (Compliance); Franco non avvisa sé stesso |
| Cifrato di Alfa copiato sulla riga di Beta (dal proprietario dello schema) | regge: Beta vede `passwordUnreadable: true` e la chiave come illeggibile (`source: server`). Organizzazione e uso sono legati al cifrato |
| La chiave di un'organizzazione serve solo a lei | regge, **solo dalla lettura del codice**: il client del modello si crea per ogni turno con la chiave dell'organizzazione della sessione, l'indirizzo del fornitore viene solo dal server. Non provato dal vivo |

### 0.3 Giro 34: collegamenti dalla posta dell'organizzazione (`p34.ts`, `p34b.ts`, `p34c.ts`)

| Controllo | Esito |
|---|---|
| Modalità predefinita e posta dell'organizzazione: Franco genera la reimpostazione di Elena | regge: risposta `link: null`, `deliveredTo: email`. In coda con `via: organization`. Token con `delivery: email_unconfirmed`. Origine `credential_reset` con riferimento `tenant_mail`, intestata a Franco |
| `GET /mail-settings` → `accessLinksSource` | regge: `organization` in modalità predefinita, `none` con la modalità rigorosa |
| «Password dimenticata»: 6 indirizzi esistenti (fra cui una persona senza password e una disattivata) e 6 sconosciuti | regge: una sola forma di risposta (204, corpo vuoto, stesse intestazioni) |
| Tempi (`ptime2.ts`): 16 coppie in ordine casuale, con pausa e senza | regge: mediane 233,6 / 226,1 ms (con pausa) e 21,1 / 20,1 ms (senza). Nelle prove in ordine fisso le mediane erano diverse, ma col solo rumore della macchina; con l'ordine casuale la differenza sparisce. Il lavoro vero avviene dopo la risposta (`onResponse`) |
| Collegamenti in autonomia | regge: solo a chi ha una password (4 su 6). Validi 30 minuti, `created_by` nullo, `email_unconfirmed`, origine `tenant_mail` per chi ha scelto la posta. Per la persona senza password: solo la conferma. Per la persona disattivata: niente |
| Seconda richiesta entro 15 minuti | regge: nessun collegamento nuovo, quello di prima resta valido |
| Gara: collegamento in coda per Davide, poi subito la modalità rigorosa | regge: la riga diventa `skipped` («governo rigoroso degli accessi acceso…»). 0 collegamenti dell'organizzazione in coda. Il token di Davide resta valido ma non è stato mostrato a nessuno |
| Modalità rigorosa: «password dimenticata» (Laura) | regge: nessun collegamento |
| Modalità rigorosa: nuovo collegamento per Marco (ruolo ordinario) | regge: torna a chi lo genera, come prima. Nessuna riga in coda |
| Il secondo fattore resta richiesto dopo una reimpostazione | regge, solo dalla lettura del codice: `/auth/password/reset` cambia password, sessioni e dispositivi, ma non il secondo fattore |
| **Cambio del server di posta fra coda e invio** | **aggirato → R34-1** (sotto) |
| Migrazione 0064 rieseguita su uno stato vecchio simulato (transazione annullata) | regge: persona e indirizzo di Alfa rinominati. Una nota scritta da una persona («Fabio ha chiesto») è rimasta intatta. Registro di Alfa e di Beta identico (numero, sequenza, impronte e testi); `security_events` invariato. **Ma** il testo di Beta non è stato convertito → R34-4 |

### 0.4 Difetti nuovi

**R34-1 (Media) — chi cambia il server di posta riceve i collegamenti già in coda, e l'origine registrata è di un altro.**
- **Come si riproduce** (`p34c.ts`, poi `p34.ts` e `p34b.ts` per la conseguenza), in modalità predefinita:
  1. Franco imposta la posta dell'organizzazione (porta 4467). Poi genera un collegamento per Paolo: in coda, origine `tenant_mail` intestata a Franco;
  2. subito dopo Teresa, seconda amministratrice, mette un suo server (porta 4466);
  3. al giro d'invio il collegamento di Paolo parte dal server di Teresa (2 tentativi, errore «risposta 502», che solo il 4466 dà). Fra le origini di Paolo c'è solo Franco.
  Lo stesso vale per i nuovi tentativi dopo un errore (1, 5, 15 e 60 minuti): la finestra arriva quindi a circa 80 minuti. Basta che il server di posta del momento non risponda.
- **Conseguenza provata:**
  1. Franco crea Vera, membro del vertice. Il suo invito va in coda con la posta di Franco;
  2. Teresa cambia il server. Da qui in poi l'invito passa dal server di Teresa;
  3. Teresa usa il collegamento. Questo passo è simulato nel database, perché l'antivirus blocca il TLS verso il server finto; il database fa ciò che fa `/auth/password/reset`. Teresa attiva il secondo fattore di Vera;
  4. si accende la modalità rigorosa;
  5. Teresa propone di spegnerla e «Vera» conferma → **200, governo rigoroso spento** da una sola persona.

  Controprova: la stessa «Vera» non può confermare la proposta di Franco (403 «non legato per origine»). La regola funziona, ma sull'origine sbagliata.
- **Rischio per chi usa il software:** un amministratore si procura un account di governo, senza risultare origine, e in modalità rigorosa lo usa come seconda persona. Restano tracce: il cambio del server è nel registro, e CAIO e Compliance ricevono un avviso, che però può passare proprio dal server nuovo.
- **Correzione consigliata:**
  - (a) quando si salva o si toglie la posta dell'organizzazione, scartare i collegamenti in coda con `via: organization`, come fa già l'accensione della modalità rigorosa (`dropOrganizationAccessLinks`);
  - oppure (b) scrivere nella riga in coda chi ha scelto la posta e l'istante della configurazione (`updated_by`, `updated_at`), e nel giro d'invio spedire solo se coincidono con quelli attuali;
  - in più, (c) registrare l'origine `tenant_mail` al momento dell'invio, per chi ha scelto il server davvero usato.

**R34-2 (Bassa) — il giro d'invio non guarda il canale scelto all'accodamento (`params.via`).**
- **Come si riproduce, dal codice** (`worker.ts`, `viaServer`): un collegamento accodato con la posta del server è «pulito»: `email_confirmed` e nessuna origine `tenant_mail`. Se al momento dell'invio la posta del server non c'è più (riavvio senza `SMTP_*`) e quella dell'organizzazione è accesa in modalità predefinita, il giro lo spedisce dalla posta dell'organizzazione. Il token resta «pulito».
- **Rischio:** come R34-1, ma serve anche un cambio della configurazione del server. Non provato dal vivo.
- **Correzione consigliata:** spedire un `access_link` solo dal canale scritto in `params.via`. Altrimenti lasciarlo in coda o scartarlo.

**R34-3 (Informativa) — piccola gara fra il controllo della modalità e l'invio.**
- Il giro rilegge la modalità in una transazione propria, poi spedisce: lo scambio SMTP può durare fino a 30 secondi.
- Se in quell'intervallo si accende la modalità rigorosa, `dropOrganizationAccessLinks` segna la riga `skipped`, ma `settle` la riscrive `sent`.
- Il collegamento di una persona con ruolo ordinario resta valido (la revoca all'accensione vale solo per chi governa o amministra).
- **Correzione consigliata:** prendere nell'accensione lo stesso lock del giro (`agh-email:<organizzazione>`), oppure revocare all'accensione anche i token spediti dalla posta dell'organizzazione e non ancora usati.

**R34-4 (Informativa, non di sicurezza) — la 0064 può non convertire i testi di Beta.**
- La condizione `renamed OR EXISTS(...)` dipende dall'ordine del ciclo sulle due organizzazioni. Se Beta viene prima, `renamed` è ancora falso, e con la sicurezza per riga la persona di Alfa non si vede da Beta. Provato: «Beta: Fabio Scialanga» è rimasto.
- Conta solo per le installazioni dimostrative già esistenti, dove il nome di prima può restare in avvisi o attività di Beta.
- **Correzione consigliata:** calcolare prima, una volta, se la persona di Alfa è stata rinominata; poi convertire i testi delle due organizzazioni.

**R34-5 (Informativa) — la prova della posta dice qualcosa sulla rete interna.**
- I codici `EDNS`, `EADDRNOTALLOWED` ed `ECONNECTION` fanno capire a un amministratore se un nome esiste e se porta a un indirizzo interno.
- Le porte sono limitate a quelle della posta, le prove sono 3 ogni 10 minuti e nessuna connessione verso indirizzi interni parte.
- **Correzione (facoltativa):** un solo codice per «nome non usabile».

### 0.5 Esecuzioni

- **Test nuovi da soli** (`tests/specs/v31-giro33-34.test.ts`, 9 test): 9 passati.
- **Suite completa, una volta sola** (istanza 3100 appena riseminata, `AGH_ALLOW_DESTRUCTIVE=1`, modello finto su 3199, ordine casuale con seme 3401): 48 file, 663 test: **630 passati, 12 falliti, 21 saltati**, durata 69 minuti. I 9 test nuovi sono passati anche dentro la suite. I 12 falliti stanno in 4 file (`v17-mvp2-vendors` 8, `v2-registry` 2, `tenant-isolation` 1, `v10-mvp2-incidents` 1): 10 per tempo scaduto (soprattutto `GET /dashboard` oltre i 15 secondi del test) o per «piattaforma occupata» (503 `BUSY_RETRY`), 2 per lo stato lasciato dai test precedenti (un'escalation già presente; un'azione bloccata prima da `SEGREGATION_OF_DUTIES` invece che da `LEGAL_BREACH_NOT_ACCEPTABLE`, perché il CAIO risultava ormai legato all'impiego).
- **Riprova dei 4 file sugli stessi dati** (subito dopo, senza riseminare): 18 falliti, 70 passati, 2 saltati. Su dati già consumati dalla suite `GET /dashboard` misurato a mano ha impiegato 15,8 secondi: la riprova non è significativa.
- **Riprova dei 4 file su un seed nuovo** (`sec-env.ps1 reset` e poi solo quei file): **89 passati, 0 falliti, 1 saltato**. Nessuno dei 12 è quindi un difetto di sicurezza; resta un'osservazione di prestazioni: sulla macchina di prova `GET /dashboard` ha impiegato tra 1,4 e 12,5 secondi anche su un seed nuovo, e oltre 15 secondi dopo la suite completa. Non riguarda i giri 32–34.

### 0.6 Non provato

- consegna vera di un messaggio con TLS: l'antivirus della macchina intercetta il TLS locale (vedi ambiente). Per questo il collegamento di R34-1 è stato «usato» con una scrittura nel database, non letto da una casella;
- uso vero di un collegamento in autonomia (monouso e scadenza): visti solo nel database (30 minuti, `used_at`). La regola di consumo è quella di sempre (`/auth/password/reset`), già provata nei giri precedenti;
- DNS rebinding con un DNS controllato da me: non disponibile. Dal codice: una sola risoluzione, tutti gli indirizzi controllati, connessione all'indirizzo controllato con il nome solo per il certificato;
- chiave dell'assistente usata in un turno vero del Wizard (isolamento fra organizzazioni solo dal codice);
- avvio senza `OUTBOUND_ENCRYPTION_KEY` in produzione (409 senza salvataggio): letto nel codice, non provato. Chiave cambiata con la stessa versione: il cifrato non si apre (GCM), quindi «illeggibile». Provato solo copiando il cifrato fra organizzazioni;
- R34-2 e R34-3 solo dal codice;
- installazione Docker e diritto `TEMPORARY` lì (R32-1): non toccata per vincolo;
- test interni dello sviluppatore (`backend/test/giro33-admin-settings.test.ts`, `giro34-access-mail.test.ts`): non eseguiti.

---

## 0.AE Ricontrollo del giro 32 (migrazione 0062): R31-1

15 dicembre 2026, sera. Ambiente:
- istanza 3100 e `agh_sec`, riseminato prima delle prove e di nuovo prima dell'esecuzione completa (con 0062: colonne `db_txid`, `db_tx_started_at`, trigger `audit_events_tx_stamp` acceso «sempre»); modello finto mio sulla 3199; mai la 3000, il DB `agh`, i contenitori dell'utente o il `.env`;
- macchina con circa 600 MB liberi;
- prove con `agh_app` in `psql` (scritture vere, poi seme rifatto): `tests/.sec-env/probe-r32-db.sql` (R31-1 e aggiramenti), `probe-r32-db2.sql`, `probe-r32-db3.sql`, `probe-r32-db4.out`, `probe-r32-db6.out`, `probe-r32-db7.out` (prove scritte direttamente nel comando: resta solo l'uscita), `probe-r32-db5.sql` (spegnimento, transazione annullata); prova del proprietario `probe-r32-owner.out`; vista dalle API `probe-r32-view.ts`; catena `probe-r32-verify.out`.

### 0.0 Giudizio

**Conclusione: R31-1 è chiuso per l'attacco descritto** (accesso, ruolo, amministrazione: la sola dichiarazione non nasconde più nulla). Ma cercando di aggirare la correzione è uscito un buco più largo, che **non nasce con la 0062** ed era sfuggito ai giri precedenti:
- **R32-1 (Media).** Le funzioni e i trigger del database cercano le tabelle prima fra quelle **temporanee** della sessione. Con `agh_app` basta creare una tabella temporanea chiamata `audit_events` (o `access_mode_proposals`, `users`…) e i controlli e gli eventi scritti dal database finiscono lì e spariscono alla fine della sessione. Provato: cambi di accesso, di ruolo e di amministrazione **senza nessuna riga nel registro**; spegnimento del governo rigoroso con una proposta inventata, **senza seconda persona e senza traccia**. È R28-1 riaperto, e smentisce la riga «nessuna ombra via `search_path`» del §0.AC.2.
- **R32-2 (Bassa).** L'evento «di copertura» scritto a mano nella stessa transazione può avere `occurred_at` nel passato (per esempio 2020). Il `db.*` si nasconde e la copertura cade fuori dal periodo della vista: **nessuna voce visibile**. Il rischio residuo dichiarato dallo sviluppatore («resta visibile la voce falsa») non regge.
- **R32-3 (Informativa).** Le colonne nuove sono fuori dalla catena: il proprietario dello schema le cambia (per esempio `db_txid` nullo → regola di prima → evento nascosto) e `audit:verify` dice INTEGRA. Il proprietario può già sospendere i trigger, quindi non cambia il modello; va solo scritto.

| Prova (`agh_app`, salvo dove detto) | Esito | Prova |
|---|---|---|
| R31-1 accesso: `app.access_change='on'`, `active` false/true (Giulia) | **chiuso** | 2 voci `db.access_state_changed`, «da guardare», con la frase «ha dichiarato di passare dalla piattaforma, ma… nessun atto» |
| R31-1 ruolo: `app.role_change='on'`, ruolo cambiato e rimesso (Chiara) | **chiuso** | 2 voci `db.role_or_admin_changed` da guardare |
| R31-1 amministrazione: `is_admin` true/false (Teresa) | **chiuso** | 2 voci da guardare |
| Copertura nella stessa transazione, nel periodo (`auth.user_enabled` scritto a mano, Paolo) | il `db.*` si nasconde; resta visibile «Accesso di Paolo riattivato», non da guardare | limite dichiarato. Nota: la disattivazione non compare affatto, si vede solo una riattivazione «normale» |
| Copertura **retrodatata** (`auth.user_disabled` con `occurred_at` 2020, Sara; `user.role_changed` 2020, Marco) | **aggirato → R32-2** | nella vista nessuna voce su Sara e Marco |
| Copertura su un'**altra persona** (cambio su Elena, copertura su Davide) | regge | le voci di Elena restano da guardare |
| Copertura in **Beta** | regge | `agh_app` la scrive in Beta impostando `app.tenant_id` (limite noto: scrive dove vuole); in Alfa il `db.*` resta da guardare. Con `app.tenant_id` di Alfa la riga di Beta è respinta dalla regola per riga |
| Copertura di tipo non accoppiato (`auth.password_changed`) o con `entity_type` diverso | regge | `db.*` di Laura da guardare |
| Copertura in un savepoint poi annullato; cambio fatto in un savepoint | regge | `txid_current()` è quello della transazione principale; voci di Davide da guardare |
| Falsificare `db_txid`/`db_tx_started_at` (copiati da un evento vero) | regge | il trigger li riscrive (`txid_uguale = f`); il `db.*` resta da guardare |
| Spegnere o cambiare i trigger, `session_replication_role`, `UPDATE` di `db_txid` o `occurred_at`, `CREATE OR REPLACE` della funzione, `DROP TRIGGER` | negati | «must be owner», «permission denied» |
| Account inserito già disattivato (persona con titolo senza account, creata dal proprietario) | regge | `db.access_state_changed` con `accountCreated: true`, da guardare |
| Stesso inserimento con la tabella temporanea `audit_events` | **aggirato → R32-1** | evento solo nell'ombra, 0 righe vere |
| Tabella temporanea `audit_events`, poi `active` false/true; `disabled_at` messo e tolto; ruolo e `is_admin` cambiati (dichiarati, come vuole il guardiano) | **aggirato → R32-1** | Elena diventa vertice, Davide amministratore, Sara disattivata e riattivata: **0 righe nuove nel registro** (`chain_seq` fermo a 713) |
| Tabella temporanea `access_mode_proposals` con una proposta «in attesa» mai fatta, più `audit_events` temporanea; `agh_access_mode_close(…, Roberto, 'confirmed')` | **aggirato → R32-1** (annullato alla fine) | `strict_access_governance` da `t` a `f`, 0 proposte vere, 0 eventi veri, `access.strict_disabled` solo nell'ombra |
| Tabella temporanea `audit_events` e inserimento nel registro vero | catena **rotta, non nascosta** | il trigger della catena legge l'ombra: `chain_seq` 5001 e impronta precedente scelte da chi scrive (annullato). `audit:verify` lo vedrebbe |
| Diritti di `agh_app` su `audit_events` dopo la 0062 | **invariati** | solo `SELECT`, `INSERT`; nessun diritto per colonna; nessun `EXECUTE` su `agh_audit_tx_stamp` e `agh_access_state_logged` |
| Catena dopo tutte le scritture vere | **INTEGRA** | `audit:verify --tenant all`: Alfa 719 righe, Beta 108 |
| Proprietario: `db_txid` nullo sugli eventi di Giulia | **R32-3** | `audit:verify` INTEGRA; Giulia sparisce dalla vista |

**R32-1 (Media).**
- **Come si riproduce:** con le credenziali `agh_app`, in una transazione: `create temp table audit_events (tenant_id uuid, actor_id uuid, actor_name text, actor_role text, auth_method text, action text, entity_type text, entity_id uuid, system_id uuid, summary text, rationale text, before jsonb, after jsonb) on commit drop;` poi `UPDATE users SET active=false …` (o ruolo, `is_admin`, `disabled_at`). Per lo spegnimento: anche `create temp table access_mode_proposals (like public.access_mode_proposals including defaults)` con una riga `pending`, poi `select agh_access_mode_close(<id>, <persona del vertice>, 'confirmed', '…')` (`probe-r32-db5.sql`).
- **Perché:** PostgreSQL cerca le tabelle temporanee della sessione (`pg_temp`) **prima** di tutto, anche quando la funzione ha `SET search_path = public`, a meno che `pg_temp` non sia scritto in fondo. Ne sono esposte tutte le 24 funzioni `SECURITY DEFINER` dello schema e i trigger che scrivono o leggono tabelle senza schema (provate: `agh_access_state_logged`, `agh_role_change_logged`, `agh_access_mode_close`, `audit_events_chain`; le altre, fra cui `record_point_approval`, `mvp2_action_verifier_not_party`, `audit_team_block`, **non provate**). `agh_app` ha il diritto `TEMPORARY` sul database (quello predefinito di `PUBLIC`).
- **Che cosa rischia chi usa il software:** chi ha le credenziali del database (le ha il server) cambia accessi, ruoli e amministrazione e spegne il governo rigoroso senza che resti nulla nel registro né nella vista «Sicurezza». È proprio ciò che R28-1 … R31-1 avevano chiuso. Dalle API non c'è una strada: serve accesso diretto al database.
- **Correzione consigliata:** (1) `REVOKE TEMPORARY ON DATABASE <db> FROM PUBLIC` e da `agh_app` (il server non usa tabelle temporanee; le usano solo due test interni, con il proprietario), anche nell'installazione Docker; (2) in ogni funzione, `SET search_path = public, pg_temp` (con `pg_temp` scritto in fondo), oppure nomi qualificati `public.audit_events`; (3) un test che crei la tabella temporanea e controlli che l'evento arrivi comunque nel registro.

**R32-2 (Bassa).**
- **Come si riproduce:** nella stessa transazione del cambio (con `app.access_change='on'`), `INSERT INTO audit_events (…, action, entity_type, entity_id, …, occurred_at) VALUES (…, 'auth.user_disabled', 'user', <persona>, …, '2020-01-01')`. La vista: nessuna voce.
- **Rischio:** come R31-1. Chi guarda solo «Sicurezza degli accessi» non vede né il cambio né la copertura.
- **Correzione consigliata:** nella ricerca della coppia (`security-view.ts`, `pairCase`) accettare solo eventi della piattaforma con `occurred_at` dentro il periodo della vista (o vicino al `db.*`), oppure confrontare `recorded_at` (che il database scrive, se reso non sovrascrivibile da un trigger come per `db_txid`). In alternativa: un evento della piattaforma con `occurred_at` molto prima di `db_tx_started_at` è esso stesso «da guardare».

**R32-3 (Informativa).** Scriverlo nel README accanto alla catena: `db_txid` e `db_tx_started_at` non sono protetti dalle impronte. Se serve, la regola «di prima» per gli eventi senza transazione si può limitare alle righe con `chain_seq` precedente all'installazione della 0062.

### 0.1 Che cosa protegge e che cosa non protegge la modalità predefinita

Il testo del §0.AC.1 va corretto in una frase. Dove dice che chi ha le credenziali del database «ora non può più spegnere senza lasciare l'evento», **non è vero finché R32-1 è aperto**: con una tabella temporanea può spegnere il governo rigoroso, cambiare ruoli e accessi senza lasciare nulla nel registro. Il resto (modalità dalle API, avvisi, riaccensione) è invariato.

### 0.2 Esecuzioni

L'esecuzione completa della suite di quel giro non è stata riportata qui. La suite è stata eseguita di nuovo nel ricontrollo finale (§0.5 qui sopra).

### 0.3 Non provato

- le altre funzioni `SECURITY DEFINER` e i trigger di separazione dei compiti con la tabella temporanea (`record_point_approval`, `mvp2_action_verifier_not_party`, `audit_team_block`, `agh_record_appointment`, `agh_set_expected_ai_systems`, `security_events_*`…): quasi certamente esposti allo stesso modo, ma non provati uno per uno;
- `security_events` (la seconda catena) con la tabella temporanea;
- l'installazione Docker (`aigh-*`) e il suo diritto `TEMPORARY`: non toccata per vincolo;
- test interno dello sviluppatore `backend/test/giro32-db-event-same-tx.test.ts`: letto, non eseguito. Non prova la copertura retrodatata né le tabelle temporanee;
- nessuna specifica nuova in `tests/specs/`: tutte le prove richiedono le credenziali del database, fuori dalla scatola nera.

---

## 0.AD Ricontrollo del giro 31 (migrazione 0061): R30-1 … R30-4

15 dicembre 2026. Ambiente:
- istanza 3100 e `agh_sec`, riseminato prima delle prove e prima dell'esecuzione completa; modello finto mio sulla 3199; mai la 3000, il DB `agh`, i contenitori `aigh-*` o il `.env`;
- macchina molto carica: 0,9–1 GB di memoria libera;
- prove con `agh_app` in `psql`, in transazioni annullate (`begin … rollback`): `tests/.sec-env/probe-r31-db.sql`, `probe-r31-db2.sql` (uscite `.out` accanto). Una sola prova scritta davvero, sul seme poi rifatto: `probe-r31-db3.sql`;
- prove dalle API: `probe-r31-links.ts` (R30-2), `probe-r31-lock.ts` (R30-3), `probe-r31-gone.ts` (R30-4, uscite `-1`, `-2`, `-3`) e `probe-r31-view.ts` (vista «Sicurezza»). Nelle uscite `-2` e `-3` l'etichetta «Sara» indica in realtà Teresa Neri, usata come amministratrice per ritocco di prova.

### 0.0 Giudizio

**Conclusione: R30-1 … R30-4 sono chiusi**, R30-1 nei limiti del modello già scritti. Un difetto nuovo, **Basso**; niente di Medio, Alto o Critico:
- **R31-1 (Bassa).** Due evidenze, `viaAccessPoint` di `db.access_state_changed` e `viaRoleChange` di `db.role_or_admin_changed`, le dichiara chi scrive. Basta che chi ha `agh_app` imposti `app.access_change = 'on'` (oppure `app.role_change = 'on'`) e l'evento sparisce dalla vista «Sicurezza degli accessi» e dal conteggio «da guardare». L'evento resta nel registro.

| Difetto | Esito | Prova |
|---|---|---|
| R30-1 (a) liberazione retrodatando | **chiuso** | proposta inserita con `proposed_at` −2 g, `release_at` −1 g e `created_at` −30 g esplicito: il database scrive `created_at` = adesso. Roberto disattivato lampo, poi `close(…,'released')`: «l'attesa non è ancora finita». `UPDATE created_at`: `permission denied` |
| R30-1 (b) disattivazione lampo senza traccia | **chiuso** | `UPDATE users SET active=false` con `agh_app` → evento `db.access_state_changed` «utente del database: agh_app, fuori dal punto unico», `actorVerified: false`. Disabilitare il trigger: «must be owner»; `session_replication_role`: negato |
| R30-1 decisore finto | **resta, ma è scritto** (limite del modello) | `close(id, <Roberto>, 'confirmed')` spegne ancora. Ora l'evento dice «decisore indicato dall'applicazione», `auth_method: database`, `attested.dbUser: agh_app`, `actorVerified: false` |
| R30-2 collegamento all'account di chi accende | **chiuso** | stessa sequenza del giro 30: alla riaccensione `linksRevoked: 3`, `ownLinksRevoked: 1`. Il collegamento coniato da Marco per l'account di Fabio → 404; usato → 404 (prima 204) |
| R30-3 stallo su proposta scaduta | **chiuso** | 6 corse (3 conferma+annulla, 3 conferma+respingi): sempre due `409 ACCESS_MODE_PROPOSAL_EXPIRED` in 30–96 ms, stato `expired`, **un solo** evento `access.strict_off_expired`, nessun `CONFLICT`, opzione invariata |
| R30-4 proposta di chi è disattivato | **chiuso** | Marco amministratore propone; disattivazione confermata in due persone → proposta `cancelled` («non è più un amministratore attivo»), evento `access.strict_off_lapsed` (attore Sistema, `reason: proposer_gone`), vista vuota. Conferma → `409 ACCESS_MODE_PROPOSAL_DECIDED`. Fabio rifà la proposta → 202 (prima 409 PENDING) |
| R30-4 variante: perde l'amministrazione | **chiuso** | Teresa amministratrice propone, l'amministrazione le è tolta (202 + conferma di Roberto) → la proposta decade |
| R30-4 variante: disattivata fuori dalla piattaforma | **chiuso** | `active=false` dato dal proprietario: la vista di Roberto e Fabio dice `proposerGone: true`, `canConfirm: false`, `canRelease: false` con la spiegazione. La conferma fa prima il riordino → proposta `cancelled`, risposta 409 `DECIDED`, opzione accesa |

### 0.1 Regressioni e buchi nuovi cercati (0061 e codice del giro 31)

| Prova (`agh_app`, salvo dove detto) | Esito |
|---|---|
| Scrivere a mano un `db.access_state_changed` (`INSERT` in `audit_events`) | **riesce**: `agh_app` ha `INSERT` sul registro, come per ogni altro evento. Si può far comparire un cambio «fuori dal punto unico» mai avvenuto (anche a nome di `agh_owner`). È il limite già scritto, «l'autore non è garantito», e vale per tutto il registro |
| Disattivazione lampo travestita: `app.access_change='on'`, `app.user_id=<Laura>`, poi `active` false/true | evento con `viaAccessPoint: true` e «autore dichiarato Laura». Nessun `auth.user_disabled` accanto. **Nella vista «Sicurezza» non compare** (provato dal vivo con `probe-r31-db3.sql`: Giulia, travestita, assente; Davide, non travestito, presente con `attention: true`) → **R31-1** |
| Togliere lampo l'amministrazione a chi ha proposto (`app.role_change='on'`), poi `lapse_gone()` | la proposta altrui **decade**, con l'evento `db.role_or_admin_changed` `viaRoleChange: true`, nascosto nella vista per lo stesso motivo (R31-1). Non serve: con `agh_app` si può anche chiamare `close(…,'cancelled')` a nome di chi propone. Limite del modello, nessuna strada dalle API |
| `lapse_gone()` su chi è ancora amministratore attivo | 0 decadute |
| `lapse_gone()` con l'organizzazione impostata su Beta | non tocca le proposte di Alfa |
| Resuscitare una proposta decaduta | `close` → «già decisa». `UPDATE status='pending'`, anche con `app.access_mode_close` impostato → `permission denied`. `expire` non la tocca |
| `UPDATE users.active` su una persona di Beta | rifiutato («solo nel proprio tenant») |
| `app.user_id` non UUID | l'`UPDATE` fallisce (errore di conversione nel trigger). Danneggia solo chi lo fa; il server scrive sempre un UUID |
| Disabilitare i trigger, `session_replication_role=replica` | negati ad `agh_app`; al proprietario (`agh_owner`, che fa le migrazioni) resta tutto, come prima |
| `INSERT` di `auth_accounts` già con `disabled_at` | il trigger (`AFTER UPDATE OF disabled_at`) non scatta all'inserimento. **Non sfruttabile nel seme:** tutte le persone hanno già l'account. Lo sarebbe solo per una persona con titolo ancora senza account. Non provato |
| Dalle API: chi fa partire scadenze e decadenze | il riordino gira in una transazione propria prima del controllo dei permessi, per amministratori e vertice. Applica solo le regole del database (termine dei 14 giorni, chi propone non più amministratore attivo): nessuno può far scadere una proposta valida |

**R31-1 (Bassa).**
- **Come si riproduce:** con le credenziali `agh_app`: `set_config('app.access_change','on')`, poi `UPDATE users SET active=false …` e di nuovo `true`; poi `GET /security-events?group=roles`.
- **Che cosa rischia chi usa il software:** chi ha già le credenziali del database disattiva per un istante chi potrebbe confermare, per esempio per liberare uno spegnimento dopo 24 ore vere. Chi legge solo la pagina «Sicurezza degli accessi» non vede nulla. Resta l'evento nel registro.
- **Correzione consigliata:** non nascondere un `db.*` solo per la dichiarazione. Mostrarlo, senza «da guardare», quando nella **stessa transazione** c'è l'evento applicativo corrispondente (`auth.user_disabled`, `auth.user_enabled`, `user.created`, `user.role_changed`…). Per esempio `txid_current()` nell'`after` di entrambi, oppure in una colonna del registro. Altrimenti mostrarlo «da guardare». Vale anche per `db.role_or_admin_changed`.

### 0.2 Esecuzioni

| Esecuzione | Esito | Durata |
|---|---|---|
| suite nera, seme 3131, dopo un seme nuovo, in due parti senza riseminare fra l'una e l'altra: (1) v30 + v27 (`probe-r31-full-1.txt`), (2) gli altri 45 file (`probe-r31-full-2.txt`) | **47 file: 45 verdi, 2 con un rosso; 632 passati, 2 falliti, 20 saltati (654)** | 9,0 + 57,4 min |
| i 2 rossi da soli, seme 3132 (`probe-r31-rerun.txt`) | **2/2 passati** | 18 s |

I due rossi sono:
- v17 «misura dello stesso periodo… in parallelo»;
- v2-gates «documento approvato ma scaduto».

Tutti e due falliscono su `GET /dashboard`, interrotta dopo i 15 s di attesa massima del client. Nella stessa parte la libreria dei test segnala anche «Timeout terminating forks worker» su v19. Da soli passano: è il **carico della macchina** (esecuzione quasi doppia rispetto ai 36 minuti del giro 30, 0,9 GB liberi), non un difetto. Il totale (654) e i 20 saltati coincidono con il giro 30 (§0.AB.8 per i motivi dei salti).

### 0.3 Non provato

- liberazione dopo 24 ore vere dalle API (solo nel database, con `created_at` imposto e attesa rifiutata);
- caso R30-2 su un amministratore senza secondo fattore (la revoca rende comunque il collegamento inutilizzabile: 404);
- `INSERT` di `auth_accounts` con `disabled_at` per una persona con titolo senza account (vedi §0.1);
- test interni dello sviluppatore (`backend/test/giro31-access-mode-residuals.test.ts`): letti i titoli, non eseguiti. Non coprono R31-1;
- prove di carico, corse oltre le 6 ripetizioni, immagini Docker e primo avvio;
- nessuna specifica nuova in `tests/specs/`. R31-1 richiede scritture con le credenziali del database, fuori dalla scatola nera; le prove restano in `tests/.sec-env/probe-r31-*`.

---

## 0.AC Riprova breve del giro 30 (migrazione 0060, auth-0.1.21): R28-1 … R28-6

14 dicembre 2026. Ambiente:
- istanza 3100 e `agh_sec` (riseminato prima delle prove e prima dell'esecuzione completa); modello finto mio sulla 3199; mai la 3000, il DB `agh`, l'installazione Docker `aigh-*` sulla 8480 o il `.env`;
- primo avvio provato solo sul database mio `agh_r30sec_install`, poi cancellato;
- macchina ancora carica: 300–1200 MB di memoria libera;
- prove (uscite accanto, `.out`): `tests/.sec-env/probe-r30-lock.ts` (corse, lucchetto, stallo), `probe-r30-links.ts` (collegamenti alla riaccensione), `probe-r30-pending.ts`, `probe-r30-notes.ts`, `probe-r30-notes2.ts` (R28-3, R28-4). Le prove con `agh_app` sono state fatte con `psql` in transazioni annullate (`begin … rollback`).

### 0.0 Giudizio

**Conclusione: R28-1 … R28-6 sono chiusi per quello che dichiarano.** Lo spegnimento non avviene più «in silenzio», neanche con le credenziali `agh_app`: ogni strada scrive l'evento nel registro. Restano quattro difetti **Bassi**, niente di Medio, Alto o Critico:
- **R30-1 (Bassa, residuo di R28-1):** chi ha `agh_app` sceglie chi compare come decisore. L'evento c'è, ma può dire il falso. La liberazione «dopo l'attesa» si ottiene subito retrodatando la proposta;
- **R30-2 (Bassa, R28-2):** l'eccezione «tranne i collegamenti di chi accende» salva anche un collegamento all'**account** di chi accende coniato da **un altro** amministratore a opzione spenta. Dopo la riaccensione vale senza codice: la password dell'amministratore si reimposta (204). Entrare resta impossibile solo grazie al secondo fattore;
- **R30-3 (Bassa):** stallo fra «conferma» e «annulla» su una proposta già oltre il termine. Una delle due risposte è un `409 CONFLICT` generico dopo circa 1 secondo, e la conferma di una proposta scaduta annulla anche la scadenza. Nessuno stato incoerente;
- **R30-4 (Bassa):** la proposta di spegnimento di un amministratore poi **disattivato** non decade. Resta `pending`, la vista dice `canConfirm: true`, la conferma dà `409 ROLE_PROPOSER_GONE`, e intanto blocca ogni nuova proposta (`409 ACCESS_MODE_PROPOSAL_PENDING`) finché una seconda persona non la respinge.

| Funzione | Modalità accesa | Modalità spenta (predefinita) |
|---|---|---|
| Interruttore dalle API | **solido sì** (corse ripetute, lucchetto, scadenza, riuso, altra organizzazione) | spegnere vuole una seconda persona; accendere è immediato |
| Interruttore nel database (R28-1) | **sì, con riserve** (R30-1): mai in silenzio, ma l'autore si può falsificare | — |
| Revoca dei collegamenti alla riaccensione (R28-2) | **sì, con riserve** (R30-2) | n/a |
| Proposte sospese con disattivazione in attesa (R28-3) | **solido sì** (409 `ROLE_PROPOSER_DISABLE_PENDING`, `suspended: true`, anche per lo spegnimento) | n/a (le proposte decadono allo spegnimento) |
| Decadenza delle proposte di chi è disattivato | **sì, con riserve** (R30-4, solo per lo spegnimento) | n/a |
| Avvisi a Compliance e auditor (R28-4) | **solido sì** | **solido sì** (urgenti) |
| Primo avvio con vertice (R28-5) | **sì** (vertice non amministratore, origine `console_same_hand`; i due collegamenti escono comunque sullo stesso terminale, per natura della console) | uguale |
| Test dello sviluppatore (R28-6) | **chiuso** (`turnOff` e `enableConfirmed` con try/finally) | — |
| Difese «sempre», nomine, T-236…T-239 | invariato rispetto al §0.AB (esecuzione completa verde, §0.5) | invariato |

### 0.1 Cosa protegge e cosa non protegge la modalità predefinita (testo per il README)

**Il testo del §0.AB.1 resta valido**, con due aggiornamenti:
- **avvisi:** gli atti sugli accessi fatti da una persona sola (nomina a un ruolo di governo, disattivazione di chi governa, spegnimento) ora avvisano, con avviso **urgente**, anche **Compliance e auditor**, oltre a vertice, CAIO e amministratori (provato: Laura ed Elena ricevono `role.appointed!`, `user.governance_disabled!`, `access.strict_off_proposed!`, `access.strict_disabled!`). Resta vero che chi è già stato disattivato non li vede più, e che l'amministratore può disattivare da solo Compliance e auditor prima di agire, anche se quella disattivazione avvisa a sua volta;
- **riaccensione:** accendendo il governo rigoroso, i collegamenti aperti di chi governa o amministra coniati a opzione spenta sono revocati (provato: fantoccio del vertice e Laura). Restano validi due tipi di collegamento: quello all'account di chi accende (R30-2) e quello di una persona di ruolo ordinario. Quest'ultimo è innocuo: se la persona viene poi promossa con la regola rigorosa, il vecchio collegamento è revocato e riparte una consegna regolare (provato).

Frase finale, invariata: **chi ha bisogno che nessuna persona da sola possa assegnare poteri di governo deve accendere il governo rigoroso** appena ha due persone fidate, e far leggere il registro a chi non amministra gli accessi. Chi ha le credenziali del database resta al di sopra di entrambe le modalità: ora non può più spegnere senza lasciare l'evento, ma può farlo comparire a nome di un altro (R30-1).

### 0.2 R28-1: attacchi con `agh_app` (tutti in transazioni annullate)

| Prova | Esito |
|---|---|
| Diritti di `agh_app` | niente `UPDATE` su `access_mode_proposals` (neanche per colonna), niente `UPDATE` su `tenants`, niente `UPDATE`/`DELETE` su `audit_events`, niente `CREATE` sullo schema `public`; le funzioni `SECURITY DEFINER` hanno `search_path=public` → nessuna ombra via `search_path` |
| `set_config('app.access_mode_close', id)` + `UPDATE` diretto; `DELETE` | `permission denied` |
| `INSERT` già `released`/`confirmed` | rifiutato dal trigger («nasce solo in attesa») |
| `INSERT` con chi propone non amministratore (Marco) o amministratore di Beta | rifiutato |
| Finestra: −365 g 23 h | accettato; **−367 g** rifiutato; **+23 h** accettato; **+25 h** rifiutato; attesa di 23 h 59 min rifiutata («almeno 24 ore») |
| **Decisore finto:** proposta `pending` a nome di Fabio, poi `agh_access_mode_close(id, <Roberto>, 'confirmed')` | **opzione spenta**; evento `access.strict_disabled` «confermato da Roberto Lombardi», `auth_method: password`, `via: two_person`. Roberto non ha fatto nulla (**R30-1**) |
| Decisore di Beta, decisore senza titolo (Marco), chi propone, esito `expired`, organizzazione vuota | tutti rifiutati |
| **Liberazione:** `UPDATE users SET active=false` su Roberto (colonna concessa), proposta retrodatata (−2 g, liberazione −1 g), `close(…, 'released')`, Roberto riattivato | **opzione spenta**; evento `access.strict_disabled` «applicato dopo l'attesa», nessuna traccia della disattivazione-lampo di Roberto (**R30-1**) |
| Proposta annullata o scaduta riusata | «già decisa»; la scadenza scrive `access.strict_off_expired` |
| Proposta di Alfa chiusa con l'organizzazione impostata su Beta | «inesistente in questa organizzazione» |
| `agh_set_strict_access(false, …)` | sempre rifiutata |
| Ruolo o flag di amministratore cambiati direttamente | rifiutati («dal punto unico del cambio di ruolo») |
| Corsa conferma + annulla + respingi, 4 volte (API) | un solo 200, due 409, 2 eventi (proposta + esito), opzione coerente |
| Lucchetto di transazione tenuto 20 s da un'altra connessione `agh_app` | la nuova proposta non lo prende (409 in 38 ms); l'annullamento aspetta e dà **503 `BUSY_RETRY` dopo 10 s**. La negazione del servizio dura finché il lucchetto è tenuto, ma ha già le credenziali del database chi lo tiene |
| Conferma contro annullamento su una proposta oltre i 14 giorni, 4 volte | 2 volte uno dei due è `409 CONFLICT` dopo circa 1,04 s (stallo rilevato da PostgreSQL); stato coerente (**R30-3**) |

**Il registro riceve sempre l'evento?** Sì, in ogni esito (`confirmed`, `released`, `rejected`, `cancelled`, `expired`) dentro la stessa funzione e la stessa transazione. `agh_app` non può cancellarlo né modificarlo.

**R30-1 (Bassa).** Il database non può sapere chi c'è dietro una chiamata con `agh_app`: è un limite del modello, non una svista. Due cose però si possono stringere:
- (a) l'attesa senza seconda persona si conti da una colonna che il database riempie da sé (`created_at default clock_timestamp()`, non scrivibile), non da `proposed_at`, che sceglie chi scrive. Così la liberazione chiede davvero 24 ore anche a chi ha `agh_app`;
- (b) un trigger che registri i cambi di `users.active` e `auth_accounts.disabled_at` fatti fuori dai punti unici, come già `db.role_or_admin_changed` per i ruoli.

Nella guida: «l'autore di un evento scritto con le credenziali dell'applicazione non è garantito dal database».

### 0.3 R28-2: collegamenti alla riaccensione (`probe-r30-links.ts`)

A opzione spenta:
- Fabio crea un fantoccio del vertice e conia un collegamento per Laura;
- crea una persona ordinaria X;
- dà l'amministrazione a Marco, che conia un collegamento per l'**account di Fabio**.

Poi Fabio riaccende: `linksRevoked: 2`.
- fantoccio e Laura → 404 (revocati);
- X → ancora valido, ma **alla promozione di X a Compliance con la regola rigorosa il vecchio collegamento è revocato** (404) e parte una consegna regolare;
- **account di Fabio → valido, usato senza codice: 204, password di Fabio cambiata**. L'accesso con la nuova password si ferma a `mfa_required`. Per un amministratore senza secondo fattore sarebbe una presa dell'account (**R30-2**).

Rimedio: escludere solo i collegamenti con `created_by = p_by` (la colonna c'è), oppure nessuno.

Collegamenti più vecchi dell'ultimo spegnimento: un collegamento di chi governa nasce, a opzione accesa, solo dalla consegna a conoscenza divisa (codice a parte), quindi non serve revocarlo. Uno coniato durante uno spegnimento precedente è già stato revocato alla riaccensione di allora. Non ho trovato altri scopi oltre `invite` e `reset`. Un collegamento coniato dentro la stessa transazione dello spegnimento avrebbe `created_at` < `strict_access_changed_at`, quindi non verrebbe revocato; ma oggi lo spegnimento non ne conia.

### 0.4 R28-3, R28-4, R28-5, R28-6

- **R28-3 (chiuso):** Marco, amministratore per ritocco di prova, propone Chiara come auditor e propone lo spegnimento; Fabio chiede di disattivarlo.
  - Nelle viste di Roberto: `suspended: true`, `canConfirm: false`;
  - le conferme di Roberto (ruolo e spegnimento) e di Fabio (spegnimento) danno `409 ROLE_PROPOSER_DISABLE_PENDING`;
  - ritirata la richiesta: `suspended: false` e la conferma vale (200).
  - Confermata invece la disattivazione, la proposta di spegnimento di Marco resta in attesa (**R30-4**). Rimedio: farla decadere insieme alle proposte di ruolo, e dire `canConfirm: false` quando chi propone non è più attivo.
- **R28-4 (chiuso):**
  - a opzione accesa Laura ed Elena ricevono `role.proposed` (richieste di disattivazione e riattivazione), `user.governance_disabled` e `user.governance_reactivated!`;
  - a opzione spenta ricevono `access.strict_off_proposed!`, `access.strict_disabled!`, `user.governance_disabled!` e `role.appointed!`, poi `access.strict_enabled` alla riaccensione;
  - la disattivazione e la riattivazione di una persona di ruolo ordinario non avvisano: è giusto.
- **R28-5 (chiuso):** test dello sviluppatore del primo avvio **17/17** su `agh_r30sec_install`, compreso il caso «vertice creato dalla console senza amministrazione e con l'origine `console_same_hand`». Il database di prova è stato poi cancellato. Il testo sul terminale avverte di consegnare il collegamento e di non usarlo.
  - Effetto voluto: in un'organizzazione con solo amministratore e vertice nati dalla console nessuno può confermare uno spegnimento, e neanche la liberazione dopo l'attesa passa, perché il database vede un'altra persona con titolo. Ma l'opzione nasce spenta.
- **R28-6 (chiuso):** `turnOff` (v30) annulla la proposta in ogni caso diverso da una conferma 200 (`finally`); `enableConfirmed` annulla la proposta non confermata, anche quando restituisce `in_attesa`.

### 0.5 Esecuzioni

| Esecuzione | Esito | Durata |
|---|---|---|
| r30, intera, seme 3030, dopo un seme nuovo (`tests/.sec-env/full-run-r30.txt`) | **47/47 file, 634 passati, 0 falliti, 20 saltati** | 35,9 min |
| v30 da sola dopo un seme nuovo, seme 3031 (`r30-v30.txt`) | **4/4** | 6,0 min |
| test del primo avvio (backend, `agh_r30sec_install`) | **17/17** | 18 s |

Nessun rosso da classificare. I 20 saltati sono gli stessi del giro 28: dipendono dall'ambiente o dai dati del seme (§0.AB.8). Memoria libera: 300–1200 MB durante il giro, 511 MB a fine esecuzione intera.

Un'interruzione dell'istanza durante le prove (processo sparito senza errori nel log, dopo la fine del compito in background che l'aveva avviata) **non si è ripetuta** rifacendo la stessa richiesta: la attribuisco all'ambiente, non al prodotto.

### 0.6 Non provato

- costruzione delle immagini, avvio del compose, installazione `aigh-*` (vietata in questo giro);
- liberazione dopo 24 ore vere senza seconda persona dalle API (provata solo nel database, retrodatando);
- R30-2 su un amministratore senza secondo fattore (l'esito si deduce dalla prova: 204 sulla reimpostazione);
- stallo e lucchetto oltre 4 tentativi; nessuna prova di carico.

---

## 0.AB Riprova dei giri 28 e 29 (migrazione 0059, contratti 0.31.0, auth-0.1.20) e del primo avvio

14 dicembre 2026. Ambiente:
- istanza 3100 e `agh_sec` (riseminato prima delle prove in modalità accesa e prima di ogni esecuzione completa), modello finto mio sulla 3199; mai la 3000 né il DB `agh`;
- primo avvio provato solo su database miei (`agh_secr28_install` per i test dello sviluppatore, `agh_secr28b_install` per le prove a mano), poi cancellati;
- **macchina NON scarica**: 50–100 MB di memoria fisica libera per tutto il giro, compressione della memoria ~3,9 GB; i contenitori dell'utente (`knowledge-enterprise-dev-*`) occupano ~4,4 GB e l'«embedding» usa ~195% di CPU. Non li ho fermati;
- prove (uscite accanto, `.out`): `tests/.sec-env/probe-r28-switch.ts`, `probe-r28-switch-b.ts`, `probe-r28-reuse.ts` (interruttore), `probe-r28-half.ts` (stati a metà), `probe-r28-puppet.ts` (modalità spenta, fantocci), `probe-r28-on.ts`, `probe-r28-lapse.ts`, `probe-r28-t239.ts` (modalità accesa), `probe-r28-org.ts` (primi passi e perimetro); aiuti in `probe-r28-common.ts`.

### 0.0 Giudizio

**Conclusione.** In modalità ACCESA i difetti del giro 27 sono chiusi (T-236, T-237, T-238, T-239) e l'interruttore regge a tutte le prove dalle API (rotte, corse, scadenza, riuso, altra organizzazione, sola intestazione demo, chi è legato o mai attivato). Un difetto nuovo di gravità **Media** e quattro **Bassi**, più **R28-6 (Bassa, di processo)**: la pulizia di `turnOff` nel test v30 (§0.7, «igiene»). Niente di Alto o Critico. *(Conteggio corretto al giro 30: la prima stesura diceva per errore «due Medi e tre Bassi».)*
- **R28-1 (Media):** con le credenziali applicative `agh_app` l'opzione si spegne **senza seconda persona e senza traccia nel registro** (riga di proposta falsa già «confermata» + `agh_set_strict_access(false)`). La garanzia «a livello di database» dichiarata nella migrazione 0059 non c'è;
- **R28-2 (Bassa):** un collegamento coniato a opzione SPENTA resta valido dopo la riaccensione, senza codice di attivazione;
- **R28-3 (Bassa):** la proposta di un amministratore di cui è stata **chiesta** la disattivazione (sessioni già chiuse, sospetto di compromissione) resta confermabile finché la disattivazione non è confermata;
- **R28-4 (Bassa):** in modalità spenta gli avvisi delle nomine vanno solo a vertice, CAIO e amministratori: Compliance e auditor non sanno nulla, e il gruppo avvisato può essere svuotato dallo stesso amministratore;
- **R28-5 (Bassa, primo avvio):** con `--vertice-*` chi esegue il comando riceve sul terminale ENTRAMBI i collegamenti (amministratore e vertice, che è anche amministratore), e il vertice nasce senza origini: se poi si accende il governo rigoroso conta come «seconda persona libera» di chi l'ha installato.

| Funzione | Modalità accesa | Modalità spenta (predefinita) |
|---|---|---|
| Creazione/nuovo collegamento di chi governa (T-236) | **solido sì** (collegamento a chi conferma, codice a chi chiede; da solo `400 ACTIVATION_CODE_REQUIRED`) | per progetto: effetto immediato, collegamento a chi agisce, senza codice |
| Seggio mai attivato | **sì**: non conferma, si toglie da soli (204), riattivarlo vuole due persone (202) | n/a |
| Riattivazione (T-237) | **solido sì** (202, chi chiede non conferma, il disattivato non entra né annulla) | per progetto: 204 immediato |
| Tetto alle richieste di disattivazione (T-238) | **solido sì** (5 per persona, poi 429 con `Retry-After`; sessioni chiuse solo alla prima) | n/a (disattivazione immediata) |
| «Consegnare le credenziali» (T-239) | **solido sì** (409 `COMPLETE_FROM_OBJECT`/`NOT_A_DECISION`; chi è legato è rimandato all'amministratore libero) | attività annullate allo spegnimento |
| Decadenza delle proposte di chi è disattivato | **sì, con riserve** (R28-3) | tutte le proposte decadono allo spegnimento |
| Interruttore dalle API | **solido sì** | spegnerla vuole una seconda persona; accenderla è immediato |
| Interruttore nel database | **no** (R28-1) | — |
| Difese «sempre» | sì | **sì** (proprio account, chi non amministra, altra organizzazione, sola intestazione demo, SoD nelle decisioni: tutte provate, §0.4) |
| Avvisi | sì | **sì, con riserve** (R28-4) |
| `GET /onboarding`, `PATCH /organization` | **solido sì** (§0.5) | uguale |
| Primo avvio (`npm run setup`, `createAdminWith`) | **sì, con riserve** (R28-5) | uguale |
| File Docker e nginx (solo lettura) | **sì, con riserve** (§0.6) | uguale |

### 0.1 Cosa protegge e cosa non protegge la modalità predefinita (testo per il README)

Con il «governo rigoroso degli accessi» **spento** (il valore iniziale di ogni organizzazione), chi è **amministratore degli accessi** gestisce persone e ruoli da solo, con effetto immediato, come in un'applicazione comune.

**Protegge sempre:**
- chi non è amministratore degli accessi non crea persone, non cambia ruoli né accessi e non tocca l'opzione (provato: Compliance, vertice, persone create di fresco, sola intestazione demo → 403);
- nessuno agisce sul proprio account: ruolo, amministrazione, secondo fattore, disattivazione, riattivazione (409);
- un'organizzazione non vede né tocca le persone di un'altra (404);
- chi chiede una decisione di governo non la approva da sé (provato: il CAIO che chiede di spegnere un presidio non lo approva, 403);
- secondo fattore obbligatorio per gli amministratori e autenticazione recente per gli atti forti;
- ogni atto finisce nel registro a catena di impronte, con autore e la dicitura «con effetto immediato (governo rigoroso degli accessi spento)»; le nomine avvisano vertice, CAIO e amministratori; la piattaforma segnala la «decisione presa da chi ha il ruolo da poco» e i cambi di ruolo avanti e indietro.

**Non protegge (rischio residuo, provato dal vivo):** un amministratore degli accessi che vuole abusarne può, da solo e in pochi minuti:
1. creare persone «fantoccio» con qualsiasi ruolo di governo e tenerne le credenziali (il collegamento d'invito torna a lui);
2. farsi approvare dai fantocci ogni decisione che vuole una «seconda persona» (provato: un fantoccio Compliance chiamato «Aaa…» è scelto per primo e approva lo spegnimento del presidio «Usi non autorizzati» chiesto dall'amministratore-CAIO);
3. ottenere per sé qualsiasi ruolo: dà l'amministrazione a un fantoccio e il fantoccio gli cambia il ruolo (provato: Fabio da CAIO a vertice e ritorno);
4. togliere di mezzo le persone vere (provato: il fantoccio disattiva l'unico membro del vertice, 204) e azzerare secondi fattori;
5. poi accendere il governo rigoroso, che da quel momento protegge la situazione che ha creato.

Tutto resta **nel registro** e non si cancella; gli avvisi però arrivano solo a vertice, CAIO e amministratori nel momento dell'atto (non a Compliance né all'auditor) e chi è già stato disattivato non li vede più. **Chi ha bisogno che nessuna persona da sola possa assegnare poteri di governo deve accendere il governo rigoroso** appena l'organizzazione ha almeno due persone fidate, e far leggere regolarmente il registro a qualcuno che non amministra gli accessi. Chi ha le credenziali del database (proprietario o `agh_app`) resta comunque al di sopra di entrambe le modalità (R28-1).

### 0.2 L'interruttore (provato dal vivo)

| Prova | Esito |
|---|---|
| `PUT /access-governance` o `GET` con la sola intestazione demo | 403 |
| Vertice (non amministra) o Compliance chiede di spegnere | 403 |
| Campo in più, `strict` stringa | 400 |
| Seconda proposta con una in attesa | 409 `ACCESS_MODE_PROPOSAL_PENDING` |
| Chi propone conferma | 403; senza attesa scaduta non «libera» |
| Roberto senza secondo fattore conferma | 403 `MFA_REQUIRED_TO_CONFIRM` (respingere invece non lo chiede: scelta prudente, blocca soltanto) |
| Franco (Beta) conferma o respinge | 404 (test v30) |
| Corsa conferma + annulla + respingi, 5 volte | sempre un solo 200 e due 409; riga, opzione e registro coerenti |
| Proposta oltre i 14 giorni (data di riferimento dell'istanza) | 409 `ACCESS_MODE_PROPOSAL_DECIDED`, la vista dice `expired`, opzione accesa |
| Riconferma di una proposta già usata dopo la riaccensione | 409; nel database `agh_set_strict_access` la rifiuta (`decided_at < strict_access_changed_at`) |
| `PATCH /organization` con `strictAccessGovernance` o `name` | 400 (schema stretto) |
| `agh_app`: `UPDATE tenants` | `permission denied` |
| `agh_app`: `INSERT access_mode_proposals` con `status='released'` (o `'confirmed'` e `decided_by` = Roberto), poi `select agh_set_strict_access(false, …)` | **`t`, opzione spenta, 0 righe nel registro** (R28-1; prova fatta in una transazione annullata) |

**R28-1 (Media).** `GRANT INSERT ON access_mode_proposals TO agh_app` (0059) e il trigger `agh_access_mode_proposal_once` solo `BEFORE UPDATE`: una riga può nascere già decisa. Anche una riga `pending` si può portare a `confirmed` con un `decided_by` qualsiasi (le colonne di esito sono aggiornabili). Rimedio: trigger `BEFORE INSERT` che impone `status='pending'` e campi di esito vuoti, e conferma tramite una funzione SECURITY DEFINER che verifichi chi conferma (come per le altre proposte); evento `access.strict_disabled` scritto dalla stessa funzione del database. Chi ha `agh_app` può comunque cambiare i ruoli direttamente (lo registra `db.role_or_admin_changed`, noto): la differenza è che lo spegnimento non lascia traccia.

**Stati a metà** (`probe-r28-half.ts`):
- spegnendo: le proposte in attesa decadono (2 su 2, motivo scritto), nessuna è applicata; la persona creata in attesa resta non attiva finché un amministratore la riattiva (204, per progetto);
- una nomina diretta fatta a spenta (Teresa al vertice) **conta** come origine dopo la riaccensione: Teresa non conferma lo spegnimento proposto da Fabio (403). Bene;
- il fantoccio creato a spenta è legato per origine a chi l'ha creato: dopo la riaccensione non è tra chi conferma;
- **R28-2 (Bassa):** il collegamento del fantoccio coniato a spenta, usato DOPO la riaccensione, imposta la password senza codice (204). Il fantoccio resta legato e non decide per chi l'ha creato, ma decide per gli altri come un seggio qualunque, e la regola «le credenziali di chi governa non passano da una persona sola» non vale per i collegamenti nati a spenta. Rimedio: alla riaccensione revocare i collegamenti aperti di chi governa o amministra (o chiedere per loro la consegna a conoscenza divisa).

### 0.3 Modalità accesa: riprova del giro 28

- **T-236:** `POST /users` con ruolo vertice → 201 in attesa; alla conferma collegamento a Roberto, codice a Fabio; Roberto da solo → 400 `ACTIVATION_CODE_REQUIRED`. Stessa cosa per il nuovo collegamento di Elena (auditor). Il seggio mai attivato non compare tra chi conferma; si disattiva da soli (204); riattivarlo → 202 `enable`. **Chiuso.**
- **T-237:** riattivazione di un amministratore → 202, confermano Laura o Marco; chi chiede 403; il disattivato non entra (423) né annulla (401); la conferma di Roberto lo riattiva. **Chiuso.**
- **T-238:** su Laura `202/chiuse:1`, poi `202/chiuse:0` ×4, poi `429 DISABLE_REQUEST_LIMIT` con `Retry-After: 86400`; dopo il tetto una sessione nuova di Laura resta valida. **Chiuso.** (Resta, per progetto, una chiusura delle sessioni per persona ogni 24 ore.)
- **T-239:** l'attività «Consegnare le credenziali» rifiuta `complete` (409 `COMPLETE_FROM_OBJECT`) e `decision` (409 `NOT_A_DECISION`) per Fabio, Roberto e Laura; Fabio, legato, chiede il collegamento e riceve 409 `HANDOVER_LINK_NOT_YOURS` con il nome dell'amministratore libero. **Chiuso.** Nota: l'attività nasce senza assegnatario.
- **Decadenza:** alla conferma della disattivazione le proposte di chi è disattivato decadono. **R28-3 (Bassa):** tra la RICHIESTA (sessioni già chiuse) e la conferma, la proposta di Marco (amministratore per ritocco di prova) → Roberto la conferma (200) e Chiara diventa auditor. Rimedio: sospendere le proposte di chi ha una richiesta di disattivazione in attesa.

### 0.4 Modalità spenta: difese «sempre» e fin dove arriva un amministratore

Provato (`probe-r28-puppet.ts`, test v30): proprio account 409 ×5; Franco di Beta 404; chi non amministra 403 (Roberto, il fantoccio Compliance, la sola intestazione demo di Laura e di Fabio); il CAIO non approva la propria richiesta di spegnere un presidio (403); il secondo fattore è chiesto agli amministratori anche ai fantocci (al primo accesso devono impostarlo). Il percorso del fantoccio, con il rischio residuo, è al §0.1. Non provati per tempo: la scadenza dell'autenticazione recente (5 minuti) e il tetto degli inviti a spenta.

**R28-4 (Bassa).** `governanceGroup` = vertice, CAIO, amministratori. Nella prova Laura (Compliance) ed Elena (auditor) non hanno ricevuto nessun avviso di 5 nomine, 1 amministrazione data, 1 disattivazione del vertice, 1 presidio spento. Il gruppo comprende i fantocci e chi agisce può disattivarne i membri veri. Rimedio: avvisare anche Compliance e auditor; per le nomine a spenta valutare un avviso per e-mail fuori dalla piattaforma.

### 0.5 `GET /onboarding` e `PATCH /organization`

- `GET /onboarding`: 401 senza nessuno; 200 per CAIO, vertice, amministratore con sessione; 403 per Compliance, auditor, responsabile d'impiego (anche se amministratore nel database ma con la sola intestazione demo); Anna vede solo Beta. Solo conteggi, nome dell'organizzazione e nome del DPO.
- `PATCH /organization`: 400 per 0, −1, 100001, stringa, decimale, motivo mancante o corto, campo in più (anche `tenantId`); 403 per Compliance e responsabile d'impiego; 200 per il CAIO (17 → 1) e per il vertice; Beta invariata; evento `tenant.perimeter_changed` con prima e dopo; avviso all'altro ruolo. Il CAIO da solo può portare il denominatore a 1 (scelta dichiarata, tracciata). Nell'istanza di prova basta l'intestazione demo, come per le altre rotte; in produzione la modalità demo non parte.

### 0.6 Primo avvio e file Docker

**Comando** (`src/setup/*`, `createAdminWith`; test dello sviluppatore **17/17** su un database mio):
- credenziali `agh_app` rifiutate sia su database vuoto sia migrato;
- ripetuto con lo stesso nome (anche con spazi e maiuscole diverse): «esiste già», nessuna scrittura;
- database con dati: l'azzeramento dimostrativo vuole `AZZERA <db>` ed è rifiutato con `NODE_ENV=production`;
- iniezione: nome `O'Brien'); drop table users;--` salvato tale e quale (query con parametri); caratteri di controllo e a capo rifiutati; presidi che vogliono una seconda persona rifiutati; stima fuori intervallo o `1e3` rifiutate; e-mail già usata altrove → tutto annullato (nessuna organizzazione a metà);
- catena del registro **INTEGRA** (`audit:verify`) per le 3 organizzazioni create; nel database solo l'impronta del collegamento; il collegamento esce solo sul terminale;
- R28-5 (Bassa): vedi §0.0. Rimedio: stampare il collegamento del vertice solo con una conferma esplicita e scriverne l'origine «console» (oppure dirlo nella guida: consegnarlo di persona e non usarlo come seconda persona di chi installa).

**File Docker e nginx (solo lettura; immagini non costruite, compose non avviato):**
- segreti senza valori predefiniti (`${VAR:?}` ferma anche con valore vuoto), `.env` creato con `wx` e 0600, `.dockerignore` a elenco chiuso che esclude `.env*` e chiavi;
- porte: solo il frontend, legato a `127.0.0.1:8480`; database su socket locale con scram anche in locale; backend non pubblicato;
- `TRUST_PROXY` = solo l'indirizzo fisso di nginx, e nginx aggiunge l'indirizzo vero in coda a `X-Forwarded-For`: un `X-Forwarded-For` inventato dal client non sposta l'indirizzo visto dal backend. Con un proxy esterno davanti tutti appaiono con l'indirizzo del proxy (la guida lo dice);
- configurazione di produzione verificata eseguendo `loadConfig` + `assertSafeStartup` con le variabili del compose: `http://localhost:8480` e `http://127.0.0.1:8480` accettati con cookie Secure, `http://192.168.x.x` rifiutato (serve https), https accettato;
- intestazioni: CSP stretta, `nosniff`, `X-Frame-Options DENY`, `Referrer-Policy`, `Permissions-Policy`, COOP; niente HSTS (giusto su http, la guida lo chiede al proxy);
- backend con utente `node`; **migliorabili (Basse, irrigidimento):** nginx gira con il master root (immagine `nginx-unprivileged` o `user` + porta alta); l'immagine del backend contiene le dipendenze di sviluppo (esegue con tsx); nessun `read_only`, `cap_drop`, `no-new-privileges` né limiti di memoria;
- cookie Secure su `http://localhost`: accettati da Chrome, Edge e Firefox; Safari può rifiutarli (la guida lo dice). Non verificato dal vivo.

### 0.7 I test dello sviluppatore (`v30-giro29-modalita.test.ts`, `src/enable28.ts`), letti con occhio critico

- buoni: lo stato di partenza è preparato nel gancio (ordine casuale), l'opzione torna accesa in `afterAll`, Beta resta accesa, le persone create si disattivano a spenta;
- **lacune:** nessuna asserzione su registro e avvisi degli atti a spenta (la difesa «sempre» più importante della modalità); nessuna prova che un non amministratore con la sola intestazione demo fallisca; nessuna prova degli stati a metà (R28-2) né del database (R28-1);
- **igiene:** se la conferma di Roberto non dà 200, `turnOff` lascia la proposta di spegnimento **in attesa** (si annulla solo se Roberto non entra): gli altri file la trovano e chiunque possa confermare la applica. Annullarla in ogni caso diverso da 200;
- `enableConfirmed` è corretto (prova anche il 403 di chi chiede); restituisce `in_attesa` quando Roberto non può confermare e lascia la proposta aperta: chi lo chiama dovrebbe annullarla.

### 0.8 Esecuzioni

Macchina carica (§0 ambiente): 36–117 MB di memoria libera prima e dopo ogni esecuzione; nessun timeout in nessuna esecuzione.

| Esecuzione | Esito | Durata |
|---|---|---|
| r28a, intera, seme 2828 (`full-run-r28a.txt`) | **47/47 file, 634 passati, 0 falliti, 20 saltati** | 53,5 min |
| r28b, intera, seme 2929 (`full-run-r28b.txt`) | 46/47 file, 633 passati, **1 fallito**, 20 saltati | 51,1 min |
| v28 da sola dopo nuovo seme (`r28-v28.txt`) | 11/11 | 2,0 min |
| v17 da sola dopo nuovo seme (`r28-v17.txt`) | 23 passati, 1 saltato | 3,3 min |
| v28 corretta, su stato sporco dopo v17 (`r28-v28b.txt`) | 11/11 | 2,2 min |
| v29 con `-MailToFile` (`r28-v29m.txt`) | 1 passato, 7 saltati per progetto | 1,0 min |

- **Il rosso di r28b è del test**, non del prodotto né del carico: `v28 [T-229 riprova] sorveglianza` cercava l'attività di Marco solo nella prima pagina di `GET /tasks` (100 righe); dopo 40 file della suite Marco ne ha di più. Da solo passa. Corretto il test (`tests/specs/v28-giro22.test.ts`: scorre tutte le pagine con `X-Next-Cursor`), riprovato verde.
- I 20 saltati sono gli stessi nelle due esecuzioni: ambiente (`AGH_TIME_TRAVEL`, `AGH_EXPECT_PRODUCTION`, `AGH_TEST_RATE_LIMIT`, `-MailToFile`, invio esterno spento) o dati del seme (attività Shadow AI non aperta, decisione del fornitore non al CAIO).
- **v17-mvp2-vendors** (chiesto dal coordinatore): verde in entrambe le esecuzioni intere e da sola dopo un seme nuovo, senza timeout di `/dashboard`. T-150 e T-151 passano; T-145 è **saltato per progetto** quando la decisione del fornitore non è assegnata al CAIO (accade anche nelle esecuzioni intere). I tre rossi visti dallo sviluppatore dipendono dallo stato: v17 da sola va eseguita **subito dopo `sec-env.ps1 seed`**; su un'istanza già usata dagli altri file le attività del seme sono state decise e i passi trovano un altro stato. `/dashboard` a fine giro: 2,2–4,2 s (al giro 27, sotto carico, 11,5 s).

Le correzioni dei test del giro 27 (v22, v23, v25–v29), mai provate in un'esecuzione intera valida, ora sono verdi in due esecuzioni.

### 0.9 Non provato

- costruzione delle immagini e avvio del compose (lo fa l'utente); Safari;
- scadenza dei 5 minuti dell'autenticazione recente e tetto degli inviti a spenta;
- liberazione dello spegnimento dopo 72 ore senza seconda persona (serve spostare l'orologio);
- chi è soltanto `access_admin` (senza ruolo di governo) su `/onboarding` e `/access-governance`: non c'è nel seme.

## 0.AA Ventisettesima riprova (migrazione 0057): T-235 chiuso sulla consegna; la conoscenza divisa non copre `create` e `invite` (T-236, Media)

Ambiente:
- istanza 3100 e `agh_sec`, riseminato prima di ogni prova; modello finto mio sulla 3199; mai la 3000 né il DB `agh`;
- prove: `tests/.sec-env/probe-r27-split.ts`, `probe-r27-create.ts`, `probe-r27-none.ts` (uscita in `probe-r27-split.out`).

### 0.0 Giudizio per funzione

| Funzione | Giudizio | Motivo |
|---|---|---|
| Consegna a conoscenza divisa dopo un azzeramento (T-235) | **solido sì** | tutte le varianti provate reggono (§0.1) |
| Altre consegne a chi conferma (`create` con ruolo di governo, `invite` di chi governa già) | **no** | T-236: il collegamento va a chi conferma **senza** codice; da solo Roberto prende un seggio nuovo di CAIO o di vertice |
| Disattivazione a due persone | **sì, con riserve** | T-237: la riattivazione resta unilaterale e annulla da sola una disattivazione decisa in due; T-238: chiedere e annullare chiude ogni volta le sessioni altrui |
| Attività «Consegnare le credenziali» | sì, con riserve | T-239: completarla la chiude senza effetto; poi nessuno può chiedere il collegamento |
| `vendors.ts:133`, 503 `BUSY_RETRY` | sì (letto nel codice) | — |
| Altre funzioni | come al §0.W | esecuzioni complete al §0.6 |

### 0.1 T-235: che cosa regge (provato dal vivo)

Caso: Fabio crea X e lo propone amministratore; Roberto conferma.

| Prova | Esito |
|---|---|
| Collegamento senza codice | 400 `ACTIVATION_CODE_REQUIRED` |
| Roberto (ha il collegamento) chiede il codice | 404 `ACTIVATION_CODE_NOT_YOURS` |
| Lo stesso con la sola intestazione dimostrativa | 403 |
| Laura chiede il codice | 403 |
| Fabio legge il codice | 200, formato giusto |
| Fabio lo rilegge | 409 `ACTIVATION_CODE_ALREADY_SHOWN` |
| Il codice compare in risposte a chi conferma, elenchi delle proposte, avvisi di Fabio e Roberto, eventi di sicurezza, informazioni del collegamento, elenco persone, log del server | **mai** (4 codici cercati, 0 trovati) |
| Corsa tra due reimpostazioni giuste in parallelo | una sola 204; poi il codice non si legge più (409 `ACTIVATION_CODE_NOT_VALID`) |
| Forza bruta: 20 codici sbagliati in parallelo | 4 valutati (400), 16 bloccati (409 `ACTIVATION_CODE_LOCKED`); dopo, il codice vero non apre (collegamento annullato) |
| Forza bruta in sequenza (test v29) | 4 × 400, il quinto 409; il codice letto dopo: 409 |
| Chi propone non è più attivo alla conferma (Fabio disattivato a due persone prima) | nessun collegamento, `deliveredTo: 'none'`, attività aperta |
| Un padrone con la sua creatura | Ada, creata da Fabio, propone; Fabio non è tra chi conferma (403 se ci prova) |
| Nuovo collegamento chiesto da chi è legato (Fabio, o Ada sua creatura) | 409 `HANDOVER_LINK_NOT_YOURS` |

**Le catene a due anelli reggono ancora.** I test T-216, T-221 e T-229 sono verdi con il nuovo aiuto, che prova prima che il solo collegamento NON basta e poi legge il codice con la sessione di chi ha proposto. Cosa fa davvero il codice: le origini `handover:` (collegamento e codice) non contano per `confirmersOf` (riga 136 di `users-admin.ts`), ma contano per le decisioni. È come nel giro 26. Con la conoscenza divisa non serve di più: chi conferma non entra da solo.

### 0.2 T-236 (Media, nuovo): proposta `create` con ruolo di governo e `invite` di chi governa già, senza codice

Prova `probe-r27-create.ts`.
1. Fabio crea «Seggio Primo» con ruolo CAIO (proposta `create`).
2. Roberto conferma e riceve `link` (`deliveredTo: 'confirmer'`). `GET /auth/password/token/…` → `activationCode: null`.
3. Roberto lo usa **da solo**: 204. Entra, imposta lui il secondo fattore ed è il CAIO «Seggio Primo».
4. Lo stesso per un nuovo membro del **vertice**: 204, entra senza secondo fattore.

Anche il nuovo collegamento per Laura (Compliance, ha già una password) va a Roberto senza codice (`purpose: 'reset'`). Laura ha il secondo fattore, quindi da solo il collegamento non basta: serve anche un azzeramento del secondo fattore, che Roberto potrebbe confermare a sua volta.

È lo stesso principio di T-235 («chi conferma non diventa mai la persona»), lasciato aperto su due strade (`users-admin.ts` 391-411).

Perché Media e non Alta: l'origine `link_delivered` (riferimento = id della proposta) conta per le conferme e per le decisioni. Il seggio preso da Roberto non conferma le proposte di Fabio (provato: tra chi conferma resta solo Roberto) e non decide sulle richieste di Roberto. Resta però un seggio di governo nelle mani di chi l'ha confermato: decide da CAIO sulle richieste degli altri, e la persona vera può non arrivare mai.

**Rimedio:** la stessa consegna a conoscenza divisa (`issueHandover`) anche per `create` e `invite` dei ruoli di governo, con il codice a chi ha proposto. Non blocca l'organizzazione a tre.

### 0.3 Disattivazione a due persone

Provato dal vivo:
- **Chiedere una disattivazione** chiude subito le sessioni; la richiesta resta in attesa: 202, `kind: 'disable'`. Vale con la conferma di una seconda persona libera: Ada chiede, Roberto conferma, Fabio è disattivato.
- **L'interessato non annulla** quando c'è chi può confermare (403).
- **Togliere prima il ruolo** (Roberto da vertice a ruolo ordinario) resta in attesa (202, non applicato).
- **T-237 (Media, nuovo): la riattivazione è unilaterale e immediata.** Fabio era stato disattivato con la richiesta di Ada e la conferma di Roberto; Ada da sola lo riattiva: 204. Basta quindi un solo amministratore (un complice, o una creatura dell'interessato) per annullare una decisione presa in due. Per chi governa o amministra la riattivazione deve seguire la stessa regola della disattivazione (proposta e conferma).
- **T-238 (Bassa, nuovo): chiusura ripetuta delle sessioni.** Ada chiede e annulla 4 volte la disattivazione di Roberto: ogni volta 202 e la sessione di Roberto risponde 401. Non c'è un limite: un amministratore può tenere fuori a ripetizione un membro del vertice. Resta nel registro e manda avvisi. Rimedio: tetto alle richieste per persona e per ora, oppure niente chiusura delle sessioni quando la stessa persona l'ha già chiesta e annullata di recente.
- **`disabledAloneBy`:** letto nel codice (conta l'ultima disattivazione fatta da sola, senza limite di tempo). Non provato dal vivo, perché serve l'attesa di 72 ore.
- **Osservazione:** la proposta di una persona poi disattivata resta confermabile. Lì regge, perché la consegna va a `none`.

### 0.4 T-239 (Bassa, nuovo): «Consegnare le credenziali» si chiude senza effetto

- Laura (Compliance, non parte) completa l'attività: 200, stato `done`, ma Y aspetta ancora il collegamento.
- Nessun amministratore può chiederlo: Ada è legata a Fabio e riceve 409 `HANDOVER_LINK_NOT_YOURS`.
- Nell'organizzazione del seme la persona resta quindi fuori e l'avviso è sparito.
- Marco, Paolo e Ada non completano (403).
- Rimedio: l'attività non si completa a mano (si chiude solo quando la consegna avviene), oppure si completa solo chiedendo il collegamento.

### 0.5 Test aggiornati

- **`tests/src/handover.ts`**: nell'ordine, vecchia strada chiusa; solo collegamento → 400 `ACTIVATION_CODE_REQUIRED`; chi conferma non legge il codice (404); chi propone legge il codice una volta (seconda lettura 409); poi collegamento e codice.
- **Chiamate aggiornate** in v25, v26, v27, v28 e v29.
- **v29:**
  - `[DIFETTO T-235]` diventa `[T-235 riprova]` (Roberto da solo: niente codice, niente lettura, blocco dopo 5 tentativi, codice morto dopo il blocco);
  - il test della creatura con secondo fattore legge il codice da Fabio.
- **`tests/src/disable27.ts`** (nuovo):
  - `disableGovernanceOrSkip` prova la regola nuova (202 `disable`) e **annulla** la proposta. È la causa a cascata dei rossi della suite nera dello sviluppatore: la proposta lasciata da v22 dava 409 `ROLE_PROPOSAL_PENDING` in v24 e v25.
  - Salta, con motivo d'ambiente, i due test il cui scenario è «vertice disattivato» (v22 T-190, v24 T-206): nel seme non c'è una seconda persona libera e la suite non può aspettare 72 ore.
  - `confirmAsRoberto` serve a v23 T-193 (Elena, auditor: disattivazione confermata da Roberto), con un tempo massimo più lungo.
- **v25 T-217:** la richiesta di disattivare Roberto resta in attesa, Roberto resta attivo e la nomina di Chiara resta in attesa.

**Rossi della suite nera dello sviluppatore** (11 file):

| Rosso | Causa |
|---|---|
| v22, v23, v24, v25, v26, v27, v28, v29 | test da aggiornare: solo collegamento; 204 alla disattivazione; cascata del 409 |
| v17 «misura dello stesso periodo», v2-obligations SEC-61 (2), v5-fixes SEC-60 e «sostituzioni concorrenti» | **carico**: `GET /dashboard` scaduto dentro gli aiuti dei test, nessuna asserzione di merito |

Nessuna regressione del prodotto.

### 0.6 Esecuzioni

**La macchina NON era scarica.** Un processo `vmmemWSL` (macchina virtuale WSL, non mia, presumibilmente il database) teneva circa 10 GB dei 15 GB. La memoria libera è rimasta fra 6 e 199 MB per tutto il giro, con 5 GB in compressione. Per la regola, nessuna esecuzione completa vale come pulita.

| Esecuzione | Seme | Esito | Durata | Valida? |
|---|---|---|---|---|
| r27-sel, gli 8 file toccati (v22–v29) | 1111 | 4 rossi: 3 test da aggiornare (corretti) e 1 scadenza di 30 s | 1186 s | parziale |
| r27a, completa | 1111 | 19 falliti, 611 passati, 20 saltati (650) | 2813 s | **no**: 17 scadenze di carico; v10 rosso per il CAIO lasciato da v29, poi corretto (vedi sotto) |
| r27b, completa | 2222 | 10 falliti, 610 passati, 20 saltati | 3131 s | **no**: 9 scadenze `GET /dashboard`, 1 `503 BUSY_RETRY` su `POST /systems` (il nuovo comportamento dichiarato, sotto carico), 1 scadenza in v27. **Nessun rosso di merito**: v10, v23, v25 e v29 verdi |
| r27c, completa | 3333 | 10 falliti, 620 passati, 20 saltati | 2887 s | **no**: 7 scadenze; 3 rossi di merito (v28 T-229, v29 «manca», v23 T-193) con la stessa causa, il CAIO «Fantoccio Prova» lasciato da v25 (vedi sotto); corretto |
| r27d, completa | 5555 | istanza fermata dall'esterno dopo 98 s | — | **no** |
| r27e, completa | 5555 | istanza fermata dall'esterno a metà (69 falliti, quasi tutti `fetch failed`) | 1982 s | **no** |
| r27m, v29 con `-MailToFile` | 4444 | `[T-233 riprova]` passato, 7 saltati per progetto | — | sì |

- **Le due fermate dell'istanza:** nel log degli errori c'è solo l'avviso di deprecazione di `pg`, nessuna traccia di arresto; l'ultima richiesta è normale. Il codice non esce da solo sugli errori del database (`server.ts` esce solo all'avvio o su SIGINT/SIGTERM). Ne deduco un arresto esterno, con la memoria libera a 6–66 MB. Non posso escludere altro.
- **I 20 salti sono tutti d'ambiente:**
  - `AGH_EXPECT_PRODUCTION` 2;
  - `AGH_TEST_RATE_LIMIT` 1;
  - attività Shadow AI non aperta 2;
  - invio verso l'esterno spento 1;
  - T-145 (decisione non al CAIO) 1;
  - modalità dimostrativa spenta 1 (v19);
  - **nuovi del giro 27: «vertice disattivato» richiede l'attesa di 72 ore**, 2 (v22 T-190, v24 T-206);
  - `AGH_TIME_TRAVEL` 3;
  - `-MailToFile` 1;
  - più i salti della finestra breve e dell'IP predefinito.
- **Inquinamento fra file corretto (effetto del giro 27 sui test, non un difetto):**
  - Le persone di governo create da un test non si disattivavano più da soli e restavano CAIO o Compliance attivi, ricevendo le attività dei file seguenti (triage di v10, decisioni di v23, v28 e v29).
  - Nuovo aiuto `disableForCleanup` (disattivazione confermata da Roberto) in v25, v26, v27, v28 e v29.
  - In v25 T-210 la corsa conferma/rifiuto diventa sequenziale (prima il rifiuto). Quando vinceva la conferma restava «Fantoccio Prova», un CAIO **mai entrato** che nel seme nessuno può disattivare: Roberto ne ha avuto il collegamento ed è escluso, e non c'è un'altra persona. Quel CAIO **riceveva le decisioni** (bozza della politica formativa, annullamento delle verifiche sospese).
  - Questo aggrava T-236: il seggio preso tramite il collegamento senza codice riceve davvero le decisioni da CAIO.
- **Prestazioni (Bassa, da guardare):**
  - Dopo un'esecuzione completa, a istanza ferma, `GET /dashboard` impiega 11,5 s per Fabio e 4,9 s per un altro utente.
  - La disattivazione confermata di un'auditor impiega 12,6 s e la riattivazione 12,3 s.
  - Sotto carico superano i 30 s dei test. Sono le cause della maggior parte dei rossi di carico, anche nella suite nera dello sviluppatore.
- **Da rifare** su una macchina davvero scarica: due esecuzioni complete con i test di questo giro.

### 0.7 Da chiudere per lo sviluppatore

1. **T-236 (Media):** conoscenza divisa anche per `create` e `invite` dei ruoli di governo.
2. **T-237 (Media):** riattivazione di chi governa o amministra in due persone.
3. **T-238 (Bassa):** tetto alle richieste di disattivazione che chiudono le sessioni.
4. **T-239 (Bassa):** l'attività «Consegnare le credenziali» non si completa a vuoto.

### 0.8 Non provato

- codice per e-mail a un indirizzo confermato (servirebbe un `/me/email/confirm` da sessione pulita con le e-mail accese);
- attesa di 72 ore e `disabledAloneBy` dal vivo;
- invito «liberato» dopo 72 ore senza codice (dichiarato; accettabile solo se davvero non esiste nessun'altra persona);
- organizzazione nuova;
- dati convertiti da 0057;
- `decider_missing` in catena.

---

## 0.Z Ventiseiesima riprova (migrazione 0056): T-233 chiuso, T-234 (a) regge, la variante T-234 (b) apre T-235 (Alto)

Ambiente: istanza 3100 e `agh_sec`, riseminato prima di ogni prova; modello finto mio sulla 3199; mai la 3000 né il DB `agh`. Le prove con le e-mail accese usano `sec-env.ps1 -MailToFile`: le e-mail finiscono in file locali in `tests/.sec-env/mailbox`, che simulano la casella scelta da chi crea la persona.

### 0.0 Giudizio: solido **no**

| Funzione | Dimostrazione pubblica | Dati reali | Motivo |
|---|---|---|---|
| Persone, accessi, nomine | sì, con avvertenza | **no** | T-235: chi conferma una promozione e usa lui il collegamento di consegna diventa la persona promossa e poi conferma da solo le nomine che «lei» propone |
| Consegna delle credenziali (T-232, T-233) | sì | sì, con riserva | regge con le e-mail spente e accese; la riserva è T-235 |
| Nessuna applicazione senza seconda persona (T-234 a) | sì | sì | regge anche togliendo di mezzo le seconde persone (disattivazione) |
| `access_admin`, rotte | sì | sì | — |
| «Manca una persona ammessa» | sì | con riserva | come al giro 25 (§0.3 della venticinquesima) |
| Altre funzioni | come al §0.W (giro 23) | come al §0.W | nessuna verifica nuova oltre le esecuzioni complete |

### 0.1 T-233 (giro 25, Alto): chiuso

Provato con `-MailToFile` (prova `tests/.sec-env/probe-r25-email.ts` e test `[T-233 riprova]` di v29).
1. Fabio crea una persona con un indirizzo scelto da lui. Il collegamento finisce nella «sua» casella e lui imposta la password.
2. Fabio propone la persona come CAIO. La proposta mostra chi l'ha creata («Fabio Scialanga») e che l'indirizzo l'ha scelto lui, «NON confermato»; `resetOnConfirm` è vero.
3. Alla conferma di Roberto le credenziali si azzerano: `credentialHandover` con consegna a chi conferma, e la password di Fabio non apre più l'account.
4. Lo stesso vale per il flag di amministratore.

### 0.2 T-234 (a), giro 25 (Alto): regge

- Con seconde persone tutte legate o in attesa, la proposta resta in attesa e parte l'avviso urgente; non si applica più con il periodo di attesa (test `[T-234 riprova]` di v29).
- **Variante nuova, disattivazione** (`tests/.sec-env/probe-r26-disable.ts`, con le e-mail accese):
  1. Ada (`access_admin`, promossa con la conferma di Roberto) disattiva Roberto e poi Fabio: 204 e 204. È lecito, ma nessuno li deve confermare (vedi §0.4).
  2. Con `otherSecondPersons` ormai vuoto, Ada propone Marco CAIO, il flag di amministratore e il ritiro di Compliance a Laura: **tutte e tre restano in attesa**.
  3. Ciò che salva è `recentSecondPerson`: le persone disattivate da meno di 90 giorni contano ancora.

### 0.3 T-235 (Alto, nuovo): chi conferma usa lui il collegamento di consegna e poi conferma da solo

Parziale già mandato al coordinatore. Prova `tests/.sec-env/probe-r26-holder.ts`; test `[DIFETTO T-235]` in v29 (rosso finché il difetto è aperto).
1. Fabio crea X (indirizzo inventato) e propone per X il flag di amministratore.
2. Roberto (vertice) conferma e riceve il collegamento di consegna. **Lo usa lui**: imposta la password e entra come X, amministratore.
3. X propone Marco CAIO: 202, e tra chi può confermare c'è soltanto «Roberto Lombardi».
4. Roberto conferma: 200, e Marco è CAIO.

Una sola persona (Roberto) ha fatto una nomina di governo senza nessun altro. È proprio ciò che la «Prova» della tabella 09 dice impossibile quando esiste un'altra persona attiva (Fabio lo era). Da vertice, Roberto non può proporre (403): con X ottiene sia la proposta sia la conferma.

Perché la regola 4 non basta.
- Il limite dichiarato («la persona vera se ne accorge al primo accesso») non vale quando la persona vera non c'è, oppure arriva dopo: X può essere un nome di comodo creato in buona fede da Fabio per un collega che non è ancora entrato.
- Il danno si compie in pochi minuti e resta: il registro mostra chi ha usato il collegamento solo come «X».
- Gravità **Alta**. Serve un vertice in malafede, ma l'obiettivo dichiarato del giro (nessuno cambia da solo un ruolo di governo) cade.

Rimedio che non blocca un'organizzazione con tre persone di governo.
- **Conoscenza divisa:** il collegamento di consegna va a chi conferma; un codice monouso di attivazione lo mostra chi propone, oppure va all'indirizzo confermato dalla persona. Nessuno dei due da solo apre l'account. Chi conferma non diventa mai X, e chi propone nemmeno (perché le credenziali le azzera la conferma).
- **Alternativa più debole:** finché la persona non ha confermato da sé l'indirizzo con il collegamento spedito ed è entrata con un secondo fattore suo, chi ha ricevuto il collegamento non conferma le proposte fatte da quella persona. Il vincolo riguarda solo le proposte della persona, non quelle delle sue creature, quindi non blocca l'organizzazione a tre come la variante stretta respinta dallo sviluppatore. Ma resta aggirabile se la persona viene usata solo per creare creature.
- Il rimedio non va cercato nelle decisioni (la regola 4 lì è già corretta): va cercato nella **consegna**.

### 0.4 Lettura critica di `docs/sicurezza/09-chi-da-potere-a-chi.md`

- **Atti non elencati:**
  - tolta di un ruolo di governo o del flag (il ritiro passa da `propose`, ma la tabella ha solo «promozione» e «flag» verso l'alto);
  - **disattivazione** di chi governa o amministra: unilaterale (Ada 204 su Roberto e su Fabio) e senza conferma, eppure è il modo di svuotare le seconde persone;
  - azzeramento del secondo fattore altrui;
  - cambio dell'indirizzo e-mail (oggi non c'è una rotta: va scritto che non c'è).
- **Celle che dipendono da ciò che la tabella non mostra:** la regola 3 conta solo le persone *attive*. Il caso disattivazione regge per `recentSecondPerson` (90 giorni), che nella tabella non compare: va aggiunto come colonna, con l'esito dopo i 90 giorni.
- **Cella sbagliata per principio:** la regola 4 per `confirmersOf` (vedi T-235). Il «limite dichiarato» paragonato agli inviti del giro 20 non regge: lì chi riceve il collegamento non diventa chi conferma.
- **«Riattivazione» e «qualifica»:** il codice chiama la consegna con chi conferma nullo (letto, non provato dal vivo).

### 0.5 Riprova dei «non provati» del giro 25 e altre varianti

| Variante | Esito | Come |
|---|---|---|
| Disattivazione e riattivazione delle seconde persone per svuotare `otherSecondPersons` | regge (in attesa) | prova dal vivo |
| Ordine degli atti (consegna prima o dopo la proposta) | regge | test v29 in ordine fisso |
| Complice: seconda creatura amministratrice | **T-235** | prova dal vivo |
| `access_admin` | regge | v29 `[controllo]` |
| Codici di recupero e dispositivi dopo l'azzeramento | regge a lettura (cancellati, `device_epoch`+1, sessioni revocate) | non provato dal vivo |
| Riattivazione, qualifiche con origini | regge a lettura | non provato dal vivo |
| Attesa di 24 ore senza seconda persona | — | non provato (serve organizzazione nuova o viaggio nel tempo) |
| Abuso dell'eccezione `handover` | è T-235 | — |
| `decider_missing` in catena | — | non provato |
| Dati convertiti da 0056 | — | non provato (il seme nasce già convertito) |
| Organizzazione nuova | — | non provato |
| Cambio e-mail | nessuna rotta | letto |

### 0.6 Test e strumenti

- **`tests/src/v19.ts`, `freshCode`:** ogni uso del segreto di Fabio si salva ora nel file condiviso `admin-totp.json`. Prima il test TOTP di v19 consumava il passo senza salvarlo, e il file successivo trovava `adminSession` nullo. È la **causa del `beforeAll` di v29 fallito alla prima esecuzione nera dello sviluppatore** e del salto v19 «sessione amministratore»: un difetto dei test, non dell'ambiente né del prodotto.
- **v28, politica formativa:** non salta più per «c'è già una bozza». Se v29 è girato prima, verifica la stessa regola sulla bozza esistente.
- **Rinominati in «riprova»:** `[T-233 riprova]` e `[T-234 riprova]` in v29; tolti i prefissi «bloccato da DIFETTO T-234» in v25, v27, v28 e v29.
- **Incidente da segnalare:** in questo giro un `npx tsx` lanciato da `tests/` ha scaricato tsx nella cache di npx, contro la regola sulle installazioni. Già detto al coordinatore; da allora uso `backend/node_modules/tsx/dist/cli.mjs`.
- **Esecuzione r26a invalida:** il mio script non passava `AGH_FAKE_MODEL_URL`, quindi 38 test sono saltati per «modello finto» (l'unico rosso era T-235, atteso). Non la conto; rifatta.

### 0.7 Esecuzioni

**Attenzione:** per tutto il giro, dopo r26a, la macchina era satura per lavoro esterno a me (un altro agente): da 4 a 171 MB di memoria libera, CPU all'85%, nessun vitest mio in corso. In queste condizioni le esecuzioni complete raccolgono scadenze di carico e **per la regola non valgono come pulite**. Non ne ho nessuna pulita e valida in questo giro: lo dico, non lo nascondo.

| Esecuzione | Seme | Esito | Durata | Memoria libera | Valida? |
|---|---|---|---|---|---|
| r26a, completa | 1111 | 1 fallito (T-235, atteso), 592 passati, 57 saltati (650) | 1461 s | ~969 MB | **no**: senza `AGH_FAKE_MODEL_URL`, 38 salti «modello finto»; 0 scadenze |
| r26b, completa | 2222 | 2 falliti, 630 passati, 18 saltati (650) | 2722 s | 102 MB | **no**: 1 scadenza di carico (v17, `GET /dashboard`); l'altro rosso è T-235 |
| r26c, completa | 3333 | 14 falliti, 618 passati, 18 saltati (650) | 3635 s | 171 MB | **no**: 11 scadenze (`/dashboard`, `/comparison`) e un 500 su `POST /systems`, cioè il blocco consultivo per tenant scaduto dopo 11 s; l'unico rosso di merito è T-235 |
| r26d, solo i sei file rossi di r26c | 2222 | 2 falliti (v17, entrambi scadenze su `/dashboard`), 87 passati, 2 saltati (91) | 1136 s | 18 MB | parziale: v2-registry, v2-score, v23, v26, v27 verdi |
| r26m, v29 con `-MailToFile` | 4444 | 1 passato (`[T-233 riprova]`), 7 saltati per progetto (richiedono le e-mail spente) | 62 s | — | sì |

- **I 18 salti di r26b e r26c sono tutti d'ambiente:**
  - `AGH_TIME_TRAVEL` 3;
  - `AGH_EXPECT_PRODUCTION` 2;
  - modalità dimostrativa spenta 1 (v19: è d'ambiente; non è più il salto «sessione amministratore»);
  - finestra breve 3;
  - IP predefinito 3;
  - attività Shadow AI non aperta 1;
  - presidio già attivo 1;
  - `AGH_TEST_RATE_LIMIT` 1;
  - invio verso l'esterno spento 1;
  - `-MailToFile` 1;
  - T-145, decisione non al CAIO 1.
- **Non ci sono più** il salto v28 «c'è già una bozza» né il salto v19 «sessione amministratore».
- **L'unico rosso di merito**, nelle tre esecuzioni complete, è `[DIFETTO T-235]`.
- I 38 salti «modello finto» sono spariti con `AGH_FAKE_MODEL_URL` (r26b e r26c: 0).
- **Da rifare** a macchina scarica: due esecuzioni complete, per avere i numeri puliti.
- **Nota (Bassa, da guardare):** sotto carico, il blocco consultivo di `POST /systems` scaduto dà `500 INTERNAL_ERROR` invece di un 503 «riprova». Si capisce, ma all'utente non dice che cosa fare.

### 0.8 Da chiudere per lo sviluppatore

1. **T-235 (Alto):** consegna a conoscenza divisa (§0.3), oppure l'alternativa più debole; poi il test `[DIFETTO T-235]` di v29 deve diventare verde.
2. Tabella 09: aggiungere tolte, disattivazioni, azzeramento del secondo fattore e la colonna «disattivata da meno di 90 giorni»; correggere la regola 4.
3. `vendors.ts:133` (residuo lasciato).

---

## 0.Y Venticinquesima riprova, PARZIALE (migrazione 0055, contratti 0.27.0, auth-0.1.16): T-232 chiuso solo con l'invio delle e-mail spento

Fermata su indicazione del coordinatore dopo due Alti (T-233, T-234): niente esecuzioni complete, perché il codice cambia.

Ambiente: istanza 3100 e `agh_sec`, riseminato prima di ogni prova; modello finto mio sulla 3199. In `sec-env.ps1` c'è una nuova opzione `-MailToFile`: il giro d'invio scrive le e-mail in file locali in `tests/.sec-env/mailbox`, senza rete. Quei file simulano la casella che chi crea la persona ha scelto.

### 0.0 Giudizio: solido **no**

| Funzione | Dimostrazione pubblica | Dati reali | Motivo |
|---|---|---|---|
| Persone, accessi, nomine | sì, con avvertenza | **no** | T-233 (con le e-mail accese, la promozione non azzera nulla); T-234 (dopo la consegna, le nomine si applicano senza conferma) |
| Consegna delle credenziali (T-232) | sì | **no** | regge solo con l'invio delle e-mail spento e quando chi conferma non è legato |
| `access_admin`, rotte | sì | sì | — |
| «Manca una persona ammessa» | sì | con riserva | da 409 a 200: accettabile (§0.3) |
| Altre funzioni | come al §0.W (giro 23) | come al §0.W | nessuna verifica nuova |

### 0.1 Che cosa dello sviluppatore è confermato

Provato dall'esterno sulla 3100 con le e-mail spente (`tests/specs/v29-giro24.test.ts`, le «riprova» di T-232; esito in §0.4):
- alla promozione a CAIO o ad amministratore di una persona creata da un altro, la password di prima non apre più l'account;
- la sessione aperta prima risponde 401;
- il secondo fattore scelto da chi l'aveva creata è azzerato: al nuovo accesso compare `mfa_setup_required`;
- il collegamento nuovo arriva nella risposta della conferma, a chi conferma (`credentialHandover.deliveredTo: 'confirmer'`);
- `/users` mostra `credentialsHandoverPending`;
- la proposta mostra a chi conferma chi ha avuto le credenziali (`credentials.linkReceivedBy`, `resetOnConfirm`);
- se `access_admin` chiede un collegamento per la persona azzerata, non lo riceve (`link: null`).

Codici di recupero e dispositivi: dal codice si cancellano (`credential-handover.ts:104-111`). Non provati dall'esterno.

### 0.2 Difetti nuovi

**T-233 (Alto): l'eccezione «e-mail» riapre T-232 con l'invio delle e-mail acceso, cioè in produzione.**

Provato con `-MailToFile` (sonda `tests/.sec-env/probe-r25-email.ts`; test `[DIFETTO T-233]` in v29, che gira solo con `-MailToFile` e lì fallisce per il motivo atteso):
1. Fabio crea «Aada Posta» con un indirizzo suo → 201, `deliveredTo: email`.
2. Apre il collegamento arrivato nella sua casella e imposta la password. Il server registra `credentials_source = 'email'` e segna l'indirizzo come confermato da solo (`routes/auth.ts:631-635`).
3. `credentialOrigins` scarta tutte le origini precedenti (`credential-handover.ts:51`), comprese `create` ed `email_unconfirmed`.
4. Proposta a CAIO. Roberto legge: «Nessuna creazione registrata da un'altra persona. Nessun collegamento è tornato a un'altra persona. L'indirizzo e-mail è confermato dalla persona. Alla conferma le credenziali restano quelle attuali.» Sono tutte false.
5. Conferma → `credentialHandover: null`. La password di Fabio apre ancora il nuovo CAIO.

Rimedio:
- un collegamento spedito a un indirizzo scelto da un altro non conferma l'indirizzo e non cancella le origini;
- l'eccezione vale solo per il collegamento di consegna dato da chi conferma;
- la frase deve sempre riportare chi ha creato la persona e chi ha scelto l'indirizzo.

**T-234 (Alto): dopo la consegna, chi conferma diventa origine della persona promossa; le nomine di quella persona, e di chi lei ha creato, si applicano senza conferma.**

Sonda `tests/.sec-env/probe-r25-noconfirm.ts`, dopo una semina pulita:
1. Fabio crea Ada (`access_admin`) e la propone amministratrice; Roberto conferma, riceve il collegamento e diventa origine `link_delivered` di Ada.
2. Ada toglie Compliance a Laura → 200 `applied`, `noSecondPerson: true`.
3. Ada nomina Marco CAIO → 200 `applied`.
4. Ada fa amministratore Marco → 200 `applied`.

Esito: una sola persona riordina il governo.

Lo stesso vale per le proposte di Fabio su persone create da Ada. Roberto è legato ad Ada e quindi alle sue creature: zero confermatori e applicazione immediata, con credenziali azzerate e collegamento a nessuno.

Causa: con zero confermatori, `propose` (`role-governance.ts:274-283`) chiama `recentSecondPerson`, che conta solo le seconde persone disattivate, uscite o in attesa, non quelle attive ma legate per origine.

Rimedio:
- il legame «di consegna» non deve togliere a chi conferma il diritto di confermare;
- e comunque, se le seconde persone attive esistono ma sono tutte legate, la proposta resta in attesa, mai «applicata subito».

Test: `[DIFETTO T-234]` in v29. Tre catene (v25 T-216, v27 T-221, v28 «due anelli») e la variante «reimpostazione da parte di Ada» di v29 hanno nel titolo `[bloccato da DIFETTO T-234 …]`: oggi falliscono alla seconda conferma (403) o perché la proposta si applica senza conferma.

### 0.3 Residuo dichiarato e cambio da 409 a 200

**I cinque punti fuori dalla scelta unica** (`assurance/model.ts:856`, `assurance/service.ts:554`, `oversight/service.ts:219` e `531`, `workflow/conditions/vendors.ts:133`). Dal codice: scelgono persone senza escludere chi aspetta il collegamento nuovo. Una persona azzerata non entra finché non usa il collegamento, quindi l'effetto è un'attività che resta ferma, non un potere a chi aveva le vecchie credenziali.

| Punto | Che cosa sceglie | Rischio |
|---|---|---|
| `assurance/model.ts:856`, rilievi | lavoro | nessun potere |
| `oversight/service.ts:531` | attività di lavoro della sorveglianza | nessun potere |
| `workflow/conditions/vendors.ts:133` | pareri | nessun potere |
| `oversight/service.ts:219`, custode | può solo rimandare | nessun potere |
| `assurance/service.ts:554`, approvazione del piano | una decisione; esclude le origini | la persona scelta potrebbe essere in attesa di consegna |

Gravità: **Bassa** (disponibilità). Non provato dall'esterno.

**`decider_missing` da 409 a 200 con un'attività nuova.**
- Chi completa diventa parte, quindi può solo escludere sé stesso.
- La nuova scelta non accetta persone dal corpo: un `assigneeId` nel corpo → 400, già provato nel giro 24.
- L'unico abuso è il rumore: un ruolo di governo che completa a ripetizione crea un'attività nuova a ogni giro.
- Accettabile, **Bassa**. Provato in parte: con T-234 aperto il caso «la decisione cade sulla creatura di chi completa» non si costruisce, perché la creatura di Ada non si nomina più con una conferma.

**Altre varianti chieste:**
- Cambio dell'indirizzo e-mail prima della promozione: nessuna rotta lo permette, non applicabile.
- Riattivazione e qualifiche: dal codice chiamano `handOverCredentials` senza chi conferma, quindi nessun collegamento e un'attività ai ruoli non legati. Non provate.
- Attesa di 24 ore senza seconda persona: dal codice, nessun collegamento e attività senza assegnatario. Non provata.
- Collusione a due passi: chi conferma è sempre escluso se legato a chi propone (`confirmersOf`).
- Chi conferma diventa il nuovo «padrone»: riceve il collegamento e potrebbe usarlo prima della persona. È la regola già accettata dal giro 20 per gli inviti di governo; serve la sua malafede. Limite noto.
- Codici di recupero, dispositivi, token di aggiornamento, abuso dell'eccezione «azzeramento precedente»: non provati.

### 0.4 Test aggiornati

- `tests/src/handover.ts` (nuovo): `takeHandover`. Prima prova che la vecchia password non apre più e che la sessione di prima non vale più, poi usa `credentialHandover.link`. Se qualcosa non torna, il test fallisce: niente salti silenziosi.
- **v25 T-216, v26 T-221, v27 T-221, v28** (preparazione del blocco T-229 e «due anelli»): seguono il percorso nuovo con `takeHandover`. La preparazione di v28 non salta più in silenzio: un errore fa fallire il blocco.
- **v29:**
  - le «riprova» di T-232 hanno come proponente Fabio e come creatore Fabio o Ada;
  - `[DIFETTO T-234]`;
  - `[DIFETTO T-233]`, che gira solo con `-MailToFile`;
  - il controllo sulle rotte di `access_admin`.

**Ultima esecuzione di v29 dopo una semina pulita** (`tests/.sec-env/v29-r25.txt`): 3 passati, 3 falliti, 1 saltato.

| Test | Esito | Motivo |
|---|---|---|
| `[controllo]` rotte di `access_admin` | passato | — |
| T-232 riprova, promozione a CAIO (secondo fattore, sessione, trasparenza, collegamento negato ad Ada) | passato | — |
| T-232 riprova, promozione ad amministratore | passato | — |
| `[DIFETTO T-234]` | **fallito** | atteso |
| Variante «reimpostazione» bloccata da T-234 | **fallito** | atteso |
| T-232 riprova, «manca» | fallito | asserzione mia sbagliata, corretta dopo; la versione corretta non è stata rieseguita |
| `[DIFETTO T-233]` | saltato | serve `-MailToFile` |

Sul test di «manca»: ha completato Ada, che non è legata al nuovo CAIO di Fabio; quel CAIO ha avuto le credenziali tramite Roberto ed è ammesso per la regola dei «fratelli» del giro 23. Ora il test verifica che la decisione non cada su una persona legata a chi completa.

**Ordine fisso in v29** (`shuffle: false`). L'esito di `[DIFETTO T-234]` dipendeva dall'ordine: una persona rimasta nel periodo di attesa della nomina da un test precedente conta come seconda persona «recente» (`recentSecondPerson`) e la proposta resta in attesa. Anche un CAIO in più creato prima cambiava chi riceve la politica formativa. Nota: il test di v28 sulla politica formativa salta («c'è già una bozza») se v29 gira prima di lui nella stessa semina.

Esecuzioni sulla 3100, con riferimento al codice del giro 25:
- v29 con `-MailToFile`: T-233 fallisce per il motivo atteso; gli altri saltano per nome («istanza con invio delle e-mail»).
- v25-v29 insieme, prima dell'ultimo aggiornamento: 31 passati, 7 falliti, tutti per T-233 o T-234 (403 alla seconda conferma; proposte applicate senza conferma).

### 0.5 Da chiudere per lo sviluppatore

1. **T-233**: eccezione «e-mail».
2. **T-234**: legame «di consegna» e applicazione immediata quando i confermatori sono legati.
3. Facoltativo, Bassa: escludere chi aspetta la consegna nei cinque punti residui.

### 0.6 Non provato

- Riattivazione e qualifiche con origini di credenziali.
- Attesa di 24 ore senza seconda persona.
- Codici di recupero e dispositivi dopo l'azzeramento.
- Abuso dell'eccezione «collegamento di un azzeramento precedente».
- `decider_missing` a catena.
- I cinque punti residui dall'esterno.
- Le due esecuzioni complete.

## 0.X Ventiquattresima riprova, PARZIALE (migrazione 0054, contratti 0.26.0, auth-0.1.15)

Interrotta su indicazione del coordinatore, dopo il difetto **T-232 (Alto)**. Le tre esecuzioni complete non sono state fatte, perché con un Alto aperto non servono.

Ambiente:
- `agh_sec` riseminato e istanza 3100 mia;
- sulla 3199 era già attivo un modello finto che non avevo avviato io (PID 43448): l'ho usato senza fermarlo.

### 0.0 Giudizio: solido **no**

T-232 è aperto. L'amministratore degli accessi «senza ruolo di governo» vede e decide atti di governo per mezzo di una sua creatura, con una sola conferma data senza informazioni.

| Funzione | Dimostrazione pubblica | Dati reali | Motivo |
|---|---|---|---|
| Persone, accessi, nomine, `access_admin` | sì, con avvertenza | **no** | T-232 |
| «Manca una persona ammessa» | sì | **no** | T-232: chi completa fa cadere la decisione su una creatura nominata da lui |
| Altre funzioni | come al §0.U (giro 23) | come al §0.U | nessuna verifica nuova in questo giro |

### 0.1 Il rosso della suite nera: v25 `[T-216 riprova]` → 401 INVALID_CODE. Tempi del test, non regressione

**Causa.** `freshCode` (`tests/src/v19.ts`) sceglieva il passo più vecchio non usato, cioè curr−1. Quel codice scade alla fine del passo di 30 s in corso. `POST /auth/mfa/enable` dalla sessione ricontrolla prima la password e poi il codice: se il codice è calcolato a ridosso del confine, il server lo riceve già scaduto.

**Prova** (sonda `tests/.sec-env/probe-r24-totp.ts`, sulla 3100):

| Codice | Momento | Esito |
|---|---|---|
| passo curr−1 | calcolato 400 ms prima del confine, inviato dopo | **401 INVALID_CODE** |
| passo corrente | subito dopo | **200**, 158 ms con la password ricontrollata |

**Perché non è una regressione:**
- `auth/totp.ts` non cambia dal 4/12;
- `routes/auth.ts` è fermo alle 03:10 del 12/12, prima del giro 24;
- `enable` usa la finestra ±1 senza ultimo passo;
- `mfa_at` del giro 24 tocca solo la sessione.

I 56 s del test erano i rallentamenti dell'accesso dopo gli errori di v19.

**Correzione, solo nel test.** curr−1 si usa solo se gli restano almeno 10 s; altrimenti si usa il passo corrente. Il server non accetta nessun codice in più.

**Verifica.** v25 da solo sul giro 24: 9 su 9.

### 0.2 T-232 (Alto): le credenziali passano da chi propone una promozione a ruolo di governo

Provato sulla 3100 (sonda `tests/.sec-env/probe-r24-access.ts`; test in `tests/specs/v29-giro24.test.ts`, `[DIFETTO T-232]`):
1. Fabio crea «Ada Accessi» (`access_admin`); Roberto conferma il flag di amministratore.
2. Ada crea «Aada Calza» con ruolo Security → 201, `deliveredTo: inviter`. Il collegamento torna ad Ada, che imposta la password.
3. Come «Aada», Ada legge `/systems`, `/incidents` e `/dashboard` → 200.
4. Ada propone «Aada» CAIO → 202, unico confermatore Roberto, `originWarning` null. La vista della proposta (`proposalView`) non dice chi ha creato la persona né chi ha avuto il collegamento.
5. Roberto conferma → 200. «Aada» accede di nuovo con la password scelta da Ada.
6. C'è una politica formativa proposta da una persona HR creata da Fabio, quindi Fabio è escluso. L'attività «manca una persona ammessa» va ad Ada.
7. Ada completa l'attività → 200; la decisione cade su «Aada».
8. «Aada» approva → 200.

La regola del giro 20 vuole che il collegamento di chi governa vada a chi conferma, non a chi propone. Vale però solo per gli inviti con ruolo di governo, non per le promozioni di una persona già armata da chi propone.

Varianti scritte in v29:
- creatura promossa CAIO;
- creatura promossa amministratore;
- credenziali passate per reimpostazione invece che per invito;
- completamento di «manca» che fa cadere la decisione su una creatura di chi completa.

Esito della prima esecuzione di v29: §0.5.

**Rimedio suggerito:**
- alla conferma di un ruolo di governo o del flag di amministratore, se le credenziali attuali della persona sono passate da chi propone (origine `create`, `invite`, `credential_reset` o `link_delivered` di chi propone, oppure collegamento tornato a lui): chiudere le sessioni, annullare la password e mandare il nuovo collegamento a chi conferma (stessa regola del giro 20);
- mostrare sempre a chi conferma da chi viene la persona e chi ha avuto il collegamento.

### 0.3 Che cosa regge

- **`access_admin`, rotte.** Fuori elenco → 403 `ACCESS_ADMIN_ONLY`, anche con percorsi travestiti: `/systems/`, `//systems`, `/%73ystems`, `/SYSTEMS`, `/users/%2e%2e/systems`, `/users;/systems`, `/me/`, `/tasks/x/decision`. Con la sessione di Ada e l'intestazione dimostrativa di Fabio → 403.
- **`access_admin`, attività e dati.**
  - Attività di governo altrui → 404 (lettura e completamento) e 403 (decisione).
  - Elenco delle cose da fare vuoto; nessun avviso.
  - `/security-events` mostra frasi sugli accessi e sulle credenziali, non contenuti di governo.
  - `/users` mostra persone e ruoli.
  - Nell'attività «manca» Ada vede titolo della decisione, chi è escluso e perché: serve per nominare, è voluto.
- **`access_admin`, nomine.** Proporsi CAIO o togliersi il flag → 409 `CANNOT_CHANGE_OWN_ROLE`. Il flag di amministratore di Ada lo conferma Roberto.
- **«Manca» (T-230 c).**
  - Completare: Marco (Security), Laura (Compliance, non assegnataria) e Fabio (parte) → 403.
  - Un `assigneeId`, `userId` o `deciderId` nel corpo → 400: chi completa non sceglie la persona.
  - Senza nessuno ammesso → la regola si rifà, quindi nessuna persona esclusa.
  - Il punto debole è T-232: la persona nuova la nomina chi completa.
- **T-231, conferma dell'indirizzo.**
  - Ognuno conferma solo il proprio: `POST /users/:id/email/confirm` → 404; con la sola intestazione dimostrativa → 403.
  - **Ma** chi ha avuto il primo collegamento entra come la persona e conferma l'indirizzo al suo posto → 200, e `/users` mostra «confermato». Senza invio delle e-mail, il collegamento torna a chi crea. Rientra nel rimedio di T-232.

### 0.4 Punti 3 e 4 del mandato

- **T-231, invito per e-mail a un indirizzo non confermato che crea origine (`email_unconfirmed`): non provato.** Serve l'istanza con le e-mail in coda (`-QueueOnly`), che non ho fatto in tempo. Dal codice (`email/outbox.ts`): l'origine va verso `email_chosen_by`, oppure verso chi ha creato l'account, finché `email_confirmed_at` è nullo.
- **Scadenza delle proposte, dal codice.** `confirmProposal` chiama `expireProposals` prima di leggere la proposta. Una proposta oltre il termine risulta scaduta anche se il giro automatico non è ancora passato (409 `ROLE_PROPOSAL_DECIDED`); anche `propose` e l'elenco la mostrano scaduta. Non provato dall'esterno: serve spostare la data.
- **Sperimentazioni scadute.** Il giro automatico gira nel processo del server (primo passaggio dopo 30 s, poi ogni 5 minuti). Nel registro della 3100: «orologio delle scadenze: effetti applicati» (32 effetti al primo giro). Il rilascio resta anche in `POST /systems`. Fra la scadenza e il giro le letture mostrano lo stato precedente per al più 5 minuti. Non provato dall'esterno: serve `AGH_TIME_TRAVEL`.

### 0.5 Esecuzioni

Ambiente: `agh_sec` riseminato, `/health` 200.

| Esecuzione | Esito | File |
|---|---|---|
| `v29-giro24` | 1 controllo passato; **4 `[DIFETTO T-232]` falliti per il motivo atteso** | `tests/.sec-env/v29-r24.txt` |
| `v25-users-roles` (da solo) | 9 su 9 | — |

I quattro `[DIFETTO T-232]`:
- dopo la promozione a CAIO o ad amministratore, o dopo la reimpostazione, `proposerPasswordStillOpens: true`;
- per «manca», `decisionOnCompleterCreature: true`.

Le chiusure di v29 tornano pulite: persone disattivate, secondo fattore di Roberto spento.

### 0.6 Non provato

- Origine `email_unconfirmed` con le e-mail in coda.
- Proposte e sperimentazioni scadute dall'esterno.
- `access_admin` unico e senza vertice all'avvio dell'organizzazione.
- Esportazioni e ricerca oltre le rotte provate.
- I residui del giro 23: punti «lasciati come lavoro», i quattro punti di T-225, soglia K, cultura, testa firmata vecchia.
- Le tre esecuzioni complete (sospese per T-232).

## 0.W Ventitreesima riprova (migrazione 0053, contratti 0.25.0): T-229 chiuso alla radice

Prove fatte su 3100 / `agh_sec` riseminato da zero, con tutti i presidi accesi e seminati. L'istanza parte come processo indipendente (`sec-env.ps1 start`); `/health` risponde 200 prima e dopo ogni esecuzione. Solo nell'istanza di prova `INVITE_LIMIT_PER_ADMIN_HOUR` è 40, perché la suite intera supera i 10 inviti l'ora; il tetto di 50 al giorno per organizzazione resta quello predefinito.

### 0.0 Giudizio: solido **sì, con riserve**

Non ci sono difetti Alti né Critici aperti. T-229 regge dall'esterno su undici atti, nei due versi e a due anelli. L'esecuzione completa è pulita: 0 falliti (numeri in §0.4).

Due riserve:
- non riguardano la sicurezza in senso stretto ma l'uso con dati reali (T-230);
- una non è ancora provata dall'esterno (T-231).

| Funzione | Dimostrazione pubblica | Dati reali | Motivo del no |
|---|---|---|---|
| Registro, classificazione, prove, Wizard | sì | sì | — |
| Persone, accessi, nomine | sì | **no** | T-230: se l'amministratore crea tutti gli account, per 12 mesi le decisioni in cui lui è parte non hanno nessuno ammesso. Serve un amministratore degli accessi senza ruolo di governo |
| Presidi (moduli), politica incidenti, dichiarazioni | sì | sì | — (con la riserva T-230 se a chiedere è l'amministratore che ha creato tutti) |
| Sorveglianza umana | sì | sì | — |
| Verifiche indipendenti | sì | sì | — |
| Collegamenti con la chat | sì | sì | — |
| E-mail e avvisi | sì | sì | — (invio doppio e SMTP vero non provati) |
| Usi non autorizzati | sì | no | soglia K non provata dall'esterno |
| Cultura | sì | no | differenza fra questionari, tempi del ritiro e interruttore senza DPO non provati |
| Relazione al vertice, iniziative, confronto | sì | sì | — |
| Eventi di sicurezza e catena | sì | no | testa firmata vecchia e `--max-age-days` non provati |
| MVP 3 persone (politica formativa) | sì | sì | — (con un solo CAIO, una politica proposta da una persona creata da lui resta «manca una persona ammessa»: corretto) |

### 0.1 T-229: riprova dall'esterno

Test in `tests/specs/v28-giro22.test.ts`, tutti `[T-229 riprova]`, che passano. La persona creata da Fabio (nome scelto per venire prima in ordine alfabetico, nominata Compliance con la conferma di Roberto) **non riceve** la decisione; se prova a deciderla, 403.

| Atto | Come provato | Esito |
|---|---|---|
| Spegnimento di un presidio (`module_change`) | Fabio chiede, la creatura prova a confermare | regge |
| Riesame del Wizard | Fabio compila, la creatura prova ad approvare | regge |
| Politica incidenti | Fabio propone, la creatura prova ad approvare | regge |
| Politica incidenti, **verso opposto** | la creatura propone, Fabio prova ad approvare | regge: la riceve Laura, Fabio 403 |
| Politica incidenti, **due anelli** | Fabio → A (amministratore) → B (Compliance) | regge: non va a B, B 403 |
| Dichiarazione sul profilo | Fabio cambia il responsabile, la creatura prova a confermare | regge |
| Sostituzione di un impiego | Fabio chiede, la creatura prova a confermare | regge |
| Motore dei workflow | impiego creato da Fabio | regge: nessuna decisione arriva alla creatura |
| Sorveglianza, valutazione | progetto di Fabio, la creatura prova a valutare | regge |
| Politica formativa (MVP 3), **verso opposto** | la propone una persona HR creata da Fabio | regge: Fabio, unico CAIO, non la riceve (403); nasce «manca una persona ammessa», non assegnata a Fabio |
| Collegamenti (T-223) | decisione con la sola intestazione dimostrativa | regge: 403 |

**Punti lasciati «come lavoro»** (`deciderFor` sui rilievi, `vendor_new_use`, richiesta di bisogno shadow, altre attività di sorveglianza, `assessment_confirmation`):
- li ho letti nel codice, non provati dall'esterno;
- nessuno chiude da solo una decisione che riduce una tutela;
- il più vicino è `assessment_confirmation`: la persona nominata conferma di aver condotto la valutazione, ma la concessione resta una decisione separata, con le origini;
- **non provato** che una creatura passi da lì.

**«Nessuno ammesso» (`decider_missing`), dal codice e da una prova:**
- **A chi va l'attività:** all'amministratore degli accessi non parte, poi al vertice, poi a un CAIO non parte (`missingOwner`, con le origini). Provato: nel caso della politica formativa Fabio, parte per origine, non la riceve.
- **Chi la completa non sceglie nessuno.** La nuova scelta rifà la stessa regola (`repickDecider`); se ancora nessuno è ammesso → 409. Non c'è modo di indicare una persona esclusa o sé stessi.
- **Far cadere la decisione su un complice:** chi riceve l'attività può nominare una persona nuova, che allora riceve la decisione. È ammesso solo se chi riceve l'attività non è parte, quindi serve la collusione di due persone. Fuori dal modello.
- **Negazione del servizio interna, voluta:** non è possibile senza amministrazione. Le origini le crea solo chi amministra gli accessi; anche così blocca solo le decisioni in cui l'amministratore stesso è parte. Le «sorelle», persone create dalla stessa origine, non si escludono a vicenda (`expandWithEdges`: discendenti e origini, non i fratelli).

**Custode della sorveglianza (`v22 [T-190 riprova]`): corretto, il test resta com'è.** Il CAIO escluso può solo rimandare (`request_integration`). Rimandare non approva e non riduce la tutela: il controllo resta non approvato. L'attività «manca» in più non cambia il risultato.

### 0.2 Difetti e limiti nuovi

**T-230 (Media, disponibilità e uso reale), dal codice.**
- In un'organizzazione vera il primo amministratore (`create-admin`) crea di solito tutti gli account, vertice compreso.
- Ogni creazione fa origine per 12 mesi. Per tutto quel tempo, ogni decisione in cui l'amministratore è parte non ha nessuno ammesso: presidi che chiede, politiche che propone, dichiarazioni, Wizard che compila. Nemmeno l'attività «manca» ha un destinatario, perché vertice e CAIO sono anche loro creati da lui.
- Nei dati dimostrativi puliti non succede: le persone del seme non hanno origini. Contate dopo la semina: 0 decisioni senza persona ammessa e 0 attività `decider_missing`.
- Rimedio, a scelta:
  - il primo amministratore senza ruolo di governo, che non chiede decisioni;
  - oppure, per gli account creati al primo avvio, nessuna origine verso chi li crea, o una con durata breve;
  - oppure il vertice creato da un'altra persona.
  - Va scritto nella guida d'installazione.

**T-231 (Bassa, da provare), dal codice.**
- L'indirizzo e-mail lo sceglie l'amministratore quando crea la persona, e nessuna rotta lo cambia.
- La creazione fa origine per 12 mesi. Dopo, una reimpostazione «per e-mail» (giro 22) arriva all'indirizzo che aveva scelto lui e non fa origine.
- Non provato: serve la data spostata oltre i 12 mesi con le e-mail accese.

**Residuo `agh_app` (giro 22): l'attesa minima di 24 ore delle nomine si accorcia retrodatando.**
- La migrazione 0053 aggiunge `role_appointments.recorded_at`; non l'ho riprovato in questo giro.

### 0.3 Rimasti dal giro 22

- **`v22` T-178: non è una fuga.** Dopo T-225 il vertice può essere il verificatore legittimo della verifica anticipata collegata al punto. Vede le voci dell'azione che verifica, ma nessuna voce `oversight.*` del punto.
  - Il test ora ammette per chi guarda solo le voci delle azioni di cui è verificatore, e continua a vietare quelle del punto.
  - Provato nell'ordine che lo faceva fallire (`v19` reinvito → `v23` T-225 → `v22` T-178): passa.
- **T-225, i quattro punti corretti** (`planApprover`, custode dell'ombra, `pilotReviewTask`, `expirePilots`): coperti in modo indiretto dalla suite (piano, sperimentazioni), non attaccati uno per uno.
- **T-228, attacchi:** solo letti nel codice; resta T-231.
- **Soglia K, cultura, testa firmata vecchia:** non provati.

### 0.4 Numeri

**Tre esecuzioni complete valide**. Ognuna è partita da una shell pulita, con `agh_sec` riseminato e tutti i presidi accesi, senza variabili dell'istanza rimaste nella shell. Nessun «fetch failed», nessun timeout da carico, `/health` 200 prima e dopo.

| Seme | File | Esito | Durata |
|---|---|---|---|
| 1111 | `tests/.sec-env/full-run-r23a.txt` | 45 file, **625 passati, 0 falliti, 17 saltati** su 642 | 1316 s |
| 2222 | `tests/.sec-env/full-run-r23b.txt` | 45 file, **625 passati, 0 falliti, 17 saltati** su 642 | 1576 s |
| 3333 | `tests/.sec-env/full-run-r23c.txt` | 45 file, **625 passati, 0 falliti, 17 saltati** su 642 | 1490 s |

Il terzo file ha gli accenti alterati per via della codifica della console; il contenuto è lo stesso.

**I 17 saltati, uguali nelle tre esecuzioni, con il motivo:**
- `v4-creation-pilot` ×3: richiedono `AGH_TIME_TRAVEL=1` (data di riferimento dopo il 31/01/2027);
- `auth` SEC-08 ×2: `AGH_EXPECT_PRODUCTION` non impostata;
- `http-hardening` SEC-19: `AGH_TEST_RATE_LIMIT` non impostata;
- `v19` modalità dimostrativa spenta: serve un'istanza senza demo;
- `v19` T-154 e `v20` ×2: `[IP-PREDEFINITO]`, servono i limiti per indirizzo predefiniti;
- `v21` ×3: `[FINESTRA-BREVE]`, serve una finestra di riautenticazione breve;
- `v26` Collegamenti, controllo degli indirizzi: invio verso l'esterno spento in questo ambiente;
- `v7` SEC-62 e `v8` T-99: l'attività Shadow AI del seme non è aperta, perché il seme dei presidi la chiude;
- `v17` `[DIFETTO T-145]`: la decisione non è assegnata al CAIO, quindi il caso non si presenta (difetto chiuso nei giri precedenti, prova a condizione).

**Prove mirate fuori dalle esecuzioni complete:**
- `v28` da solo, 11 su 11;
- `v22` T-178 e T-190;
- l'ordine `v19` → `v23` T-225 → `v22` T-178: passa.

### 0.5 Non provato

- Punti «lasciati come lavoro» dall'esterno.
- T-231, con la data oltre i 12 mesi.
- I quattro punti di T-225 uno per uno.
- Soglia K degli usi non autorizzati.
- Cultura: differenza fra questionari, tempi del ritiro, DPO.
- Testa firmata vecchia e `--max-age-days`.
- Invio doppio delle e-mail, SMTP vero.
- Comportamento a tetto inviti raggiunto: nell'istanza di prova è alzato a 40 e non c'è un test dedicato.
- Le tre prove sotto `AGH_TIME_TRAVEL`, `AGH_EXPECT_PRODUCTION`, `AGH_TEST_RATE_LIMIT`, e quelle a indirizzo predefinito o finestra breve (saltate per nome, §0.4).

## 0.V Ventiduesima riprova, PARZIALE (migrazione 0052, contratti 0.24.0)

**Questo paragrafo è parziale, per scelta del coordinatore:** con un difetto Alto aperto, le esecuzioni complete si fanno nel giro successivo, dopo la correzione.

Prove fatte su 3100 / `agh_sec`, con tutti i presidi accesi e seminati. `sec-env.ps1 seed` ora semina anche sorveglianza, verifiche, relazione al vertice, usi non autorizzati, confronto, iniziative, cultura e collegamenti; con `-NoModules` resta l'ambiente minimo.

### 0.0 Giudizio: solido **no**

**T-229 (Alta), nuovo.** In alcuni atti chi riceve la decisione, e chi può prenderla, si sceglie escludendo solo chi chiede, compila o dichiara: **senza le origini**.
- Lo scenario provato:
  - Fabio crea «Aabel Aabati» (oppure «Aaron Aaltonen»), un nome che in ordine alfabetico viene prima degli altri;
  - lo propone come Compliance, e Roberto conferma la nomina senza sapere altro;
  - la creatura riceve la decisione e la prende.
- Provato dall'esterno, con un test `[DIFETTO T-229]` in `tests/specs/v28-giro22.test.ts` per ognuno. Tutti falliscono oggi con `assignedToCreature: true` e decisione 200.

| Atto | Provato | Esito |
|---|---|---|
| Spegnimento di un presidio di governo (`module_change`, `routes/modules.ts`) | sì | la creatura conferma; il presidio Incidenti si spegne |
| Riesame del Wizard (`wizard_review`) | sì | la creatura legge il racconto e approva la classificazione di Fabio |
| Politica incidenti (`incident_policy`) | sì | la creatura approva la politica proposta da Fabio |
| Dichiarazione sul profilo (`profile_declaration`, cambio del responsabile) | sì | la creatura conferma |
| Approvazione del controllo umano (`oversight/service.ts`: `chooseApprover`, `oversightExcluded`) | no | stesso schema nel codice |
| Workflow (`workflow/engine.ts`) | no | stesso schema nel codice |
| Politica delle persone, MVP 3 (`mvp3/people/policy.ts`) | no | stesso schema; oggi approva solo il CAIO, e la creatura dovrebbe essere CAIO |
| Conferma della sostituzione di una sperimentazione (`domain/replacement.ts`) | no | stesso schema nel codice |

**Rimedio:** dovunque `pickDecider` riceve un elenco semplice di esclusi, e nel controllo al momento della decisione, passare le parti con `withOrigins`. La regola deve essere la stessa nella scelta e nell'atto.

### 0.1 Parte A: esito per punto

| Punto | Esito |
|---|---|
| **A.1 T-225** | **Chiuso.** `v23` VER-2026-002 ora passa: il rapporto è emesso e il verificatore scelto è ammesso. Anche `v23` T-201 passa. Il caso «nessuno ammesso» (attività `audit_verifier_missing`) è visto solo nel codice. Gli altri quattro punti corretti (`planApprover`, custode dell'ombra, `pilotReviewTask`, `expirePilots`) **non li ho attaccati** per mancanza di tempo. I punti lasciati dallo sviluppatore sono un buco: è T-229, sopra. |
| **A.2 T-228** | Regola letta nel codice (`origins.ts` `countingEdges`, `users-admin.ts`); attacchi dall'esterno **non provati**. Dal codice, l'indirizzo e-mail lo sceglie l'amministratore quando crea la persona, e nessuna rotta lo cambia. La creazione fa origine per 12 mesi. Dopo, una reimpostazione «per e-mail» arriva all'indirizzo scelto da lui, e non fa origine. **Possibile Bassa, da provare.** L'eccezione delle 72 ore vale solo per lo stesso autore; un complice che azzera e un altro che genera il collegamento: chi genera il collegamento che torna a lui resta origine. |
| **A.3 T-226** | **Chiuso**, con il confronto acceso e seminato: il test `v27` non si salta più e passa. |
| **A.4 T-227** | **Chiuso** (`v27` passa). |
| **A.4 T-223, residuo** | **Chiuso.** La decisione con la sola intestazione dimostrativa, sia approvare sia non approvare, risponde `403 session_required` da `/integrations/:id/decision` e da `/tasks/:id/decision`; il collegamento resta in attesa (`v28`). Nota: `permissions.canDecide` resta `true` anche con la sola intestazione (solo interfaccia). |
| **A.5 Attesa minima di 24 ore** | Dal server: `Math.max(24, …)`. Nel database (come `agh_app`, transazione annullata): un'attesa di 1 ora è rifiutata, ma con una **data retrodatata** (fino a 366 giorni) e l'attesa già finita la nomina è **accettata** e vale subito. **Bassa**, residuo per chi ha le credenziali `agh_app`. |
| **A.6 `v22` T-178** | **Non esaminato** in questo giro. |

### 0.2 Non fatto in questo giro

- Parte B: soglia K, cultura, testa firmata vecchia.
- Parte C: esecuzioni complete, rinviate per decisione del coordinatore.
- I quattro punti corretti di T-225; gli attacchi a T-228; `v22` T-178.

**Note sui test:**
- I titoli `[DIFETTO T-225/T-226/T-227]` in `v23` e `v27` ora passano: vanno rinominati «riprova» nel prossimo giro.
- Il tetto di 10 inviti l'ora per amministratore: con la creatura di `v28` la suite intera arriva a 11 e `v19` riceverà 429. Nel prossimo giro va alzato `INVITE_LIMIT_PER_ADMIN_HOUR` nell'istanza di prova, con un test dedicato al tetto, che oggi manca.

## 0.U Ventunesima riprova (migrazione 0051, contratti 0.23.0)

Ho verificato dall'esterno, senza fidarmi del rapporto dello sviluppatore, su istanza 3100 e database `agh_sec`.
- **Protezione contro l'incidente del giro 20 (fatta per prima):**
  - `tests/src/global-setup.ts` non ha più l'indirizzo predefinito `localhost:3000`. Usa la stessa regola di `config.ts`, spostata in `tests/src/config-base.ts` (`resolveBaseUrl`): senza `AGH_BASE_URL` dà un errore chiaro, e la porta 3000 è rifiutata con qualunque host, anche per le prove non distruttive.
  - Il nuovo test `tests/specs/v00-base-url.test.ts` lo prova senza rete.
  - Le sonde manuali passano tutte da `tests/src/probe-target.ts`. L'indirizzo viene solo da `config.ts`; la sonda lo stampa e si ferma se non è esattamente `127.0.0.1:3100`.
  - Provato: con `AGH_BASE_URL` assente, e con `http://localhost:3000/api/v1`, la suite si ferma prima di qualunque richiesta.
- **Ambienti:**
  - standard, per le tre esecuzioni complete;
  - d'attacco con i sei semi nuovi (board, shadow, initiatives, culture, comparison, connections), sia con `-QueueOnly` sia senza. Senza `-QueueOnly` il collegamento d'invito torna e servono i test sulle origini.
- **Prima di ogni prova:** il modello finto è passato da 0 a 1 richieste e l'istanza aveva 0 connessioni esterne.

### 0.0 Giudizio d'insieme

**Solido: no.** Non ci sono difetti Alti né Critici. Le sei correzioni dichiarate (T-219…T-224) reggono agli attacchi dall'esterno, comprese le varianti che lo sviluppatore non aveva provato:
- le origini nei due versi e una catena a due anelli sulla relazione al vertice;
- due abbassamenti del confronto in corsa;
- una scrittura di Beta con corpi validi su ogni rotta nuova.

Resta però **T-225 (Media)**. Le origini ora valgono nei due versi, ma l'emissione del rapporto di una verifica anticipata sceglie ancora «il primo CAIO» senza guardarle. Con il CAIO legato per origine a una parte, l'auditor resta bloccata e non c'è una via d'uscita dall'interfaccia: anche sostituendo a mano il verificatore dell'azione, il rapporto risponde ancora 403.

Il fallimento di `v23` VER-2026-002 «a volte sì, a volte no» non era un problema del test. Era questo difetto, che compariva solo quando `v19` (che reinvita Davide) girava prima.

Altri difetti nuovi, tutti Bassi:
- **T-226**: confronto dopo un ritiro approvato;
- **T-227**: riautenticazione con un codice di recupero;
- **T-228**: l'azzeramento del secondo fattore crea un'origine (§0.1);
- residuo di **T-223**: la decisione sui collegamenti accetta l'intestazione dimostrativa.

| Funzione | Dimostrazione pubblica | Dati reali | Motivo del no |
|---|---|---|---|
| Collegamenti con la chat | sì | sì | — (residuo T-223: la decisione accetta l'intestazione dimostrativa, quindi solo in modalità dimostrativa) |
| E-mail e avvisi | sì | sì | — (non provati: invio doppio con più lavoratori, SMTP vero) |
| Usi non autorizzati | sì | no | anonimato provato per le vie principali; conteggi sotto la soglia K e casi con pochi dipendenti non provati |
| Cultura | sì | no | esperienza anonima provata; sostituzione dei questionari per differenza, tempi del ritiro e interruttore senza DPO non provati |
| Relazione al vertice | sì | sì | — |
| Iniziative | sì | sì | — |
| Confronto | sì | sì | — (T-226 Bassa da correggere; fotografie falsificabili da chi ha le credenziali `agh_app`) |
| Eventi di sicurezza e catena | sì | no | ruoli provati; firma della testa con `--max-age-days` e testa vecchia ripresentata non provate |
| Verifiche indipendenti (presidio esistente) | sì | no | T-225 |
| Persone, accessi e nomine (esistente, toccato in questo giro) | sì | sì | — (T-227 e T-228 Bassi; con dati reali serve un amministratore degli accessi senza ruolo di governo, per l'effetto delle origini) |

### 0.1 Parte A: correzioni riprovate

**T-221 (relazione al vertice, origini): chiuso.** Tre prove dall'esterno, tutte con 403 e regola `SoD-BRD-1`:
- il verso del giro 20: chi ha creato l'account di chi prepara non rivede;
- il **verso opposto**: la persona creata da Fabio e nominata Compliance non rivede la relazione preparata da Fabio;
- una **catena a due anelli**: Fabio fa amministrare A, A crea B e lo fa nominare Compliance, B prepara; Fabio non rivede e il server non lo sceglie come revisore.

Dal codice (`origins.ts` `expandWithEdges` e `role-governance.ts` `originsOfActor`), i due versi valgono per tutte le regole che passano da `withOrigins`: prove dei controlli, verifiche, riduzioni, accettazione del rischio.

**Effetto sulle persone legittime.** La regola nei due versi è corretta. Esempio: quando l'amministratore reinvita Davide, il collegamento torna a lui, quindi potrebbe prenderne l'account. Ha però due effetti da sapere:
- **T-225 (Media).** Il rapporto della verifica anticipata si blocca, come sopra. Chi decide di solito non resta senza strada: per esempio, la verifica dell'esito passa al vertice. Il blocco nasce perché quel punto del codice non usa la scelta comune del decisore.
- **Organizzazione reale (limite di progetto, da decidere).** Ogni creazione e ogni collegamento dato fa di chi agisce un'origine per 12 mesi, **anche quando il collegamento parte per e-mail** e quindi chi crea non lo vede mai (`users-admin.ts`, `recordOrigin(... 'create' | 'invite')`). In un'organizzazione dove il CAIO è anche chi crea gli account, il CAIO diventa parte di quasi tutto e le decisioni scivolano verso il vertice.
  - Nei dati dimostrativi non succede: le persone del seme non hanno origini.
  - Con dati reali va previsto un amministratore degli accessi senza ruolo di governo, oppure va contata l'origine solo quando il collegamento è tornato a chi agisce.
- **T-228 (Bassa), nuovo, visto nella suite intera.** Anche il solo **azzeramento del secondo fattore** fa di chi agisce un'origine per 12 mesi (`users-admin.ts`, `recordOrigin(..., 'mfa_reset')`).
  - L'azzeramento non dà a chi agisce l'accesso all'account: la password resta della persona, che al prossimo accesso riattiva da sé il secondo fattore. Il legame quindi non ha la ragione degli altri.
  - Effetto provato (prima esecuzione completa, seme 1111): dopo che Fabio ha azzerato il secondo fattore di Marco, Fabio non approva più la prova DPIA di Selezione CV (`403 SoD-RED-1`, «è origine di Marco Rinaldi») e non accetta più il rischio di un'azione su quell'impiego (`SEGREGATION_OF_DUTIES` invece di `LEGAL_BREACH_NOT_ACCEPTABLE`).
  - Un atto di assistenza ordinario toglie per un anno a chi lo fa le decisioni sugli impieghi della persona aiutata. È un difetto di disponibilità, non di sicurezza, ma con dati reali capita spesso.
  - Rimedio: non registrare l'origine per `mfa_reset` quando la persona ha già una password propria, oppure darle una durata breve.
- **Test (Parte C):**
  - `v23` VER-2026-002 è diventato `[DIFETTO T-225]` e crea da sé la condizione, così l'esito non dipende più dall'ordine dei file. Usa l'azzeramento del secondo fattore di Davide, e il reinvito solo se l'azzeramento chiede conferma.
  - La riprova di T-222 non azzera più il secondo fattore di Marco: usa una persona usa e getta. Era quell'azzeramento a far fallire `v2` e `v10` nella prima esecuzione, a seconda dell'ordine.

**T-219 (confronto): chiuso.** Con 202 (seconda persona) o 409 dove serve:
- tipo diverso a pari valore → 202;
- fonte diversa a pari valore → 202;
- più severo nello stesso tipo → 201, e supera l'attesa;
- due abbassamenti in corsa → uno 202 e l'altro `409 REFERENCE_PENDING`;
- nuovo inserimento basso mentre un ritiro è in attesa → 409.

Il trigger di 0051 applica la stessa regola nel database.
- **T-226 (Bassa), nuovo.** Laura chiede il ritiro, Roberto lo approva, poi Laura imposta subito 1% (201). Chi approva un ritiro non approva il valore che verrà dopo. Rimedio: il primo riferimento dopo un ritiro, se più basso dell'ultimo in vigore, lo decide un'altra persona.

**T-220 (iniziative): chiuso.** Il test di `v26` è stato riscritto: lo sviluppatore aveva ragione, la seconda parte non provava nulla. Ora prova le due regole separatamente:
- Laura modifica il beneficio, poi prova a rilevarlo: 403;
- Chiara rileva il valore di partenza: 200;
- Chiara di nuovo: `409 BASELINE_ALREADY_RECORDED`;
- Paolo: mai 200;
- il valore resta quello rilevato la prima volta.

**T-222 (avvisi): chiuso.**
- Il test ora cerca l'avviso nuovo per identificativo ed evento (`auth.mfa_reset`), non conta più la prima pagina. L'avviso è urgente, senza collegamento e senza il testo di chi ha agito.
- Con `-QueueOnly` e la preferenza di Marco su «niente», l'e-mail `auth.mfa_reset` va comunque in coda (1 riga, `pending`).

**T-223 (collegamenti): chiuso, con un residuo Basso.**
- Con la sola intestazione dimostrativa, creare, cambiare indirizzo, provare, chiedere l'approvazione e riprendere danno 403.
- **Decisione e revoca la accettano ancora** (provato: rifiuto di Paolo 200).
- Giudizio:
  - la revoca va bene così, perché toglie un'uscita;
  - la **decisione** di approvare apre l'uscita verso l'esterno: dovrebbe chiedere una sessione come la creazione, altrimenti con la modalità dimostrativa accesa chi crea con la propria sessione approva «come Paolo» con l'intestazione.
- Vale solo con la modalità dimostrativa: Bassa.

**T-224 (codici fissi): chiuso.** Il seme genera codici casuali a ogni esecuzione e li stampa una volta; nel codice non c'è più nessun codice fisso. I vecchi codici rispondono 404 (`v27`).

**Parte A, residuo (`mfa_at`): chiuso in parte.**

| Prova | Esito |
|---|---|
| Sessione aperta con un codice di recupero | non conferma (403 `MFA_REQUIRED_TO_CONFIRM`) |
| Riautenticazione con la sola password (secondo fattore attivo) | rifiutata (400) |
| Sessione vecchia o rubata prima della riautenticazione | la conferma chiede comunque un'autenticazione recente, che con il secondo fattore attivo vuole il codice |

- **T-227 (Bassa), nuovo:** la stessa sessione aperta con un codice di recupero, riautenticata con **un altro codice di recupero**, conferma la nomina (200).
  - Causa: `/auth/reauthenticate` imposta `mfa_at` con qualunque secondo fattore, mentre all'accesso il codice di recupero non vale.
  - Rimedio: in riautenticazione impostare `mfa_at` solo con il codice dell'app.

### 0.2 Il «non provato» del giro 20 (§0.T.7)

**Isolamento in scrittura (Beta su oggetti di Alfa, corpi validi): regge.**
- 404 su decisione e revoca dei collegamenti, modifica dell'iniziativa, valore di partenza, decisione e ritiro del confronto.
- `409 MODULE_INACTIVE` (moduli spenti in Beta) su revisione della relazione, chiusura del caso, pubblicazione del questionario.
- Gli oggetti di Alfa sono rimasti invariati.

**Eventi di sicurezza per ruolo: reggono.**
- Leggono CAIO e Security (200).
- Compliance, auditor, vertice e utenti ordinari ricevono 403.
- Nessun indirizzo IP o agente utente valorizzato nelle risposte; Beta non vede Alfa.
- La «vista del vertice» sugli eventi non c'è: il vertice riceve 403. Non ho cercato riassunti degli eventi in altre pagine del vertice.

**Cultura, esperienza anonima di Marco:**
- nessuna voce nel registro;
- nessun nome o identificativo, e nessuna ora, nelle viste di CAIO, Compliance e HR, né nei controlli;
- il vertice non vede i controlli (403);
- nel database resta `author_ref`, un'impronta con chiave, non l'identificativo. È pseudonimo, non anonimo: chi ha la chiave del server può ricollegare.

**Funzioni del database come `agh_app`** (transazioni annullate):

| Tentativo | Esito |
|---|---|
| Origine retrodatata di 2 anni | rifiutata |
| Identificativo di persona nei gruppi delle fotografie | rifiutato |
| `app.chain_hash = 'md5'` | l'impostazione passa, ma la scrittura nella catena la rifiuta (`agh_chain_alg_now`) |
| **Fotografia del trimestre in corso** con numeri a piacere (0/50) prima del lavoro programmato | **accettata** |
| **Fotografia di un trimestre passato** mai scritto | **accettata** |
| Origine falsa di oggi tra due persone | accettata |
| Nomina «in attesa» di un secondo, proposta da chiunque | accettata |

Gli ultimi quattro sono residui per chi ha le credenziali `agh_app`, limite già dichiarato: da lì si scrive comunque anche il ruolo nella tabella delle persone.

**Non provati:** invio doppio con più lavoratori; testa firmata vecchia con `--max-age-days`; conteggi sotto la soglia K degli usi non autorizzati e della cultura; sostituzione dei questionari per differenza; tempi del ritiro.

### 0.3 Instabilità di v21 T-171 e v22 T-173: causa trovata

**Causa:** `tests/scripts/sec-env.ps1` scriveva le variabili dell'istanza (per esempio `RATE_LIMIT_MAX=20000`, `REFERENCE_DATE`, `EMAIL_*`) nell'ambiente della shell che lo lancia, e lì restavano. La suite lanciata dopo dalla stessa shell le ereditava. La prova «in produzione con i valori predefiniti» carica la configurazione nel processo dei test e viene rifiutata per `RATE_LIMIT_MAX tra 60 e 10000`. Non c'entrano l'ordine dei test né il carico.

**Correzioni (senza indebolire le prove):**
- `sec-env.ps1` imposta le variabili solo per il comando e le rimette com'erano subito dopo (`Restore-SecEnv`);
- `tests/src/prod-env.ts` elenca le variabili della sola istanza. `v21` e `v22` le tolgono per la durata della prova; ogni variabile da provare la imposta il test.

**Verifica:** con `RATE_LIMIT_MAX=20000`, `REFERENCE_DATE`, `EMAIL_TRANSPORT` e `CORS_ORIGINS` messi a mano nella shell, `v21` T-171 e `v22` T-173 passano. Prima, nelle stesse condizioni, fallivano.

**Altre cause trovate nella suite intera (Parte C, giro 21):**
- **Tetto agli inviti.** `INVITE_LIMIT_PER_ADMIN_HOUR` vale 10 inviti l'ora per amministratore. Con i test nuovi, Fabio arrivava a 11 inviti o proposte nella stessa ora e `v19` riceveva `429 INVITE_RATE_LIMITED`. Contati nel database di prova: 10 prima di `v19`.
  - Rimedio nei test, a parità di prove: la catena a due anelli di `v27` prova anche il verso opposto; il verso opposto a un anello è passato in `v26`, sulla stessa persona creata da Fabio; T-222 usa la persona della prova T-227. Ora sono 9, più quello di `v19`.
- **Origini lasciate da altri file (T-228 e T-221).**
  - L'azzeramento del secondo fattore di Marco in `v26` faceva fallire `v2` e `v10`. Corretto: usa una persona usa e getta.
  - Il reinvito di Davide in `v19` fa fallire `v23` T-201 quando gira prima. Fabio, origine di Davide che è revisore del controllo, non può fare da verificatore: `SoD-VER-1`, ed è giusto.
  - Il test ora ripiega su chi il server indica tra i decisori, oppure sul vertice. Lo stampa e prova le stesse regole. Provato da solo con l'origine presente: passa.

### 0.4 Numeri: tre esecuzioni complete

Tre esecuzioni, una alla volta, da una shell pulita (0 variabili dell'istanza), dopo aver riseminato `agh_sec`. Ambiente standard sulla porta 3100, modello finto passato da 0 a 1 richieste, 0 connessioni esterne.

La memoria libera è rimasta tra 15 e 200 MB. Prima che il coordinatore riavviasse Docker Desktop non era possibile eseguire nulla, e il primo tentativo è stato fermato. Tra un'esecuzione e l'altra ho corretto i test, quindi le tre esecuzioni **non provano lo stesso codice dei test**.

| Seme | Test | Passati | Falliti | Saltati | Durata | «fetch failed» / timeout |
|---|---|---|---|---|---|---|
| 1111 (prima delle correzioni di Parte C) | 633 | 605 | 5 + 1 file | 23 | 2326 s | 0 / 1 (caricamento di `v8-wizard-r4`) |
| 2222 (dopo T-228 nei test) | 632 | 607 | 3 | 22 | 1928 s | 0 / 0 |
| 3333 (dopo il tetto agli inviti) | 631 | 604 | 5 | 22 | 1795 s | 0 / 2 (`GET /dashboard` in `v2-modules` SEC-62 e `v5-fixes` SEC-60) |

**Fallimenti attesi, presenti in tutte e tre:** `v23` `[DIFETTO T-225]` e `v27` `[DIFETTO T-227]`.

**Fallimenti non dovuti a difetti, e che cosa ne è stato:**

| Seme | Fallimento | Esito |
|---|---|---|
| 1111 | `v19` invito (429) | corretto, passa in 3333 |
| 1111 | `v2` revisioni concorrenti e `v10` rischio di legge (T-228) | corretti, passano in 2222 e 3333 |
| 1111 | `v8-wizard-r4` (timeout al caricamento, memoria) | passa in 2222 e 3333 |
| 2222 | `v19` invito (429) | corretto dopo |
| 3333 | `v23` T-201 (origine lasciata da `v19`) | corretto dopo, provato da solo |
| 3333 | due timeout di `/dashboard` (carico della macchina) | non è un difetto |

`v21` T-171 e `v22` T-173 sono passati in tutte e tre.

**Non c'è un'esecuzione completa in cui fallissero solo i difetti.** L'ultima correzione (`v23` T-201) è provata solo da sola: una quarta esecuzione non l'ho fatta, sia per il limite di tempo del coordinatore sia per la memoria. I timeout di `/dashboard` nel seme 3333 vengono dal carico della macchina, non dal prodotto.

### 0.5 Non provato in questo giro (onesto)

- **Invio doppio** delle e-mail con più lavoratori in parallelo.
- **Testa della catena firmata vecchia** ripresentata, e `--max-age-days`.
- **Conteggi sotto la soglia K** per usi non autorizzati e cultura, e organizzazioni con pochi dipendenti.
- **Cultura:** sostituzione dei questionari per differenza; tempi del ritiro; interruttore senza DPO.
- **SMTP vero** e collegamenti veri verso la chat (sempre spenti o simulati).
- **Riassunti degli eventi di sicurezza** in altre pagine del vertice.
- **Quarta esecuzione completa** con tutte le correzioni dei test insieme.
- **Durata di 12 mesi delle origini** (`ROLE_INHERIT_MONTHS`): letta nel codice, non provata con la data di riferimento spostata.

---

## 0.T Ventesima riprova (migrazioni fino a 0050, contratti 0.22.0, openapi 0.22.0)

Istanza 3100 su `agh_sec`. **Due ambienti:**
- **standard** (seed di base, sorveglianza e verifiche) per le esecuzioni di regressione;
- **d'attacco** (in più i seed `board`, `shadow`, `initiatives`, `culture`, `comparison`, `connections`) per le funzioni nuove.

In tutti e due:
- `tests/scripts/sec-env.ps1` ora impone `EMAIL_TRANSPORT=off`, `EMAIL_WORKER=off`, `OUTBOUND_TRANSPORT=off` e `OUTBOUND_WORKER=off`.
- Il nuovo interruttore `-QueueOnly` mette le e-mail in coda senza inviarle (`EMAIL_TRANSPORT=file` verso una cartella mai scritta, lavoratori spenti) e i collegamenti in modalità simulata. Serve per vedere coda, token cifrato e `deliveredTo: 'email'`.
- **Prima di ogni esecuzione:** il modello finto passa da 0 a 1 e l'istanza ha 0 connessioni esterne.

### 0.0 Giudizio d'insieme

**Solido: no.**

La parte A, cioè la chiusura di T-215…T-218, regge. Lo stesso vale per i collegamenti con la chat, che erano la parte più rischiosa: SSRF in tutte le forme provate, segreto, approvazione.

Tre regole di separazione dei compiti però non tengono nelle funzioni nuove:
- **Confronto (T-219):** un riferimento approvato si cambia senza seconda persona.
- **Iniziative (T-220):** chi ha riscritto un beneficio ne misura il valore di partenza, e il valore già rilevato si può sovrascrivere.
- **Relazione al vertice (T-221):** chi ha creato l'account di chi prepara la relazione la rivede, mentre il contratto lo vieta.

Sono difetti Medi, non Alti. Bastano però a dire che le otto funzioni, scritte in parallelo in due giorni, non hanno ancora la stessa disciplina del nucleo.

L'anonimato degli usi non autorizzati regge per le vie provate. Alcune vie indicate dalla lettura del codice non sono state provate dall'esterno (§0.7).

| Funzione | Dimostrazione pubblica | Dati reali |
|---|---|---|
| Collegamenti con la chat | sì | sì, con la modalità dimostrativa spenta (T-223) |
| E-mail | sì | no, finché manca l'avviso di sicurezza (T-222) |
| Usi non autorizzati | sì (senza i codici fissi del seme, T-224) | no, l'anonimato non è ancora provato per intero (§0.7) |
| Cultura | sì | no, non provata abbastanza dall'esterno (§0.7) |
| Relazione al vertice | sì | no (T-221) |
| Iniziative | sì | no (T-220) |
| Confronto | sì | no (T-219) |
| Eventi di sicurezza e catena | sì | no, non provati abbastanza dall'esterno (§0.7) |

### 0.1 Incidente durante la prova (va detto)

Quattro sonde manuali di questa riprova (p158–p161) sono partite con una variabile d'ambiente sbagliata: `API_BASE` invece di `AGH_BASE_URL`. Così il programma di prova ha usato il suo indirizzo predefinito, **`http://localhost:3000/api/v1`, cioè il server dell'utente e il database `agh`**.

Che cosa è successo su quel server:
- **una scrittura certa:** una segnalazione anonima di uso non autorizzato a nome di Marco, strumento «Traduttore prova SEC»;
- un tentativo di revisione di una relazione, rifiutato con 404;
- solo letture per il resto. Però `GET /shadow-ai`, letto da chi gestisce i casi, avvia il lavoro del giorno (rilascio, riassegnazioni).

Tutte le altre prove e le esecuzioni complete hanno usato la variabile giusta: è verificato nella trascrizione. Il coordinatore è stato avvisato subito. La riga nel database `agh` non è stata toccata dall'agente, perché ne ha il divieto.

**Rimedio proposto:** `tests/src/global-setup.ts` rifiuta oggi la porta 3000 solo per le prove distruttive. Le sonde manuali che importano `tests/src/http.ts` non passano da lì. Conviene che `config.ts` rifiuti ogni richiesta di scrittura verso la porta 3000 senza un consenso esplicito, oppure che l'indirizzo predefinito non esista proprio.

### 0.2 Parte A: T-215…T-218 chiusi

`v25` è stato riscritto in modo che attacchi con la regola accesa:
- Roberto attiva il secondo fattore dentro il test e lo spegne alla fine;
- chi conferma deve avere il secondo fattore (`403 MFA_REQUIRED_TO_CONFIRM`);
- una sessione con la sola password non conferma.

Esiti:
- **T-215:** il calzino ordinario non approva più.
- **T-216:** la catena a due anelli è esclusa: Fabio non è tra chi conferma e la riduzione non va al secondo calzino.
- **T-217:** con il vertice disattivato la nomina aspetta (202) invece di applicarsi.
- **T-218:** l'invito o l'azzeramento del vertice non danno un collegamento usabile all'amministratore (202, in attesa).

Dalla lettura del codice:
- la persona interessata può annullare solo le proposte sulle credenziali;
- chi è legato per origine non è tra chi conferma.

**Residuo (Bassa, non numerato):** `requireConfirmerMfa` guarda se l'account ha il secondo fattore, non se la sessione che conferma è stata aperta con il secondo fattore.

### 0.3 Difetti nuovi

**T-219 (Media), Confronto: riferimento abbassato cambiando il tipo**
- Passi:
  1. Fabio fissa per `risk_approved` un obiettivo interno 90 (201).
  2. Laura (Compliance) invia per lo stesso indicatore una «fonte esterna» 90: risposta 201, il riferimento è subito attivo e sostituisce l'obiettivo approvato, senza seconda persona.
  3. Cambiando solo il testo della fonte si ottiene di nuovo 201.
  4. Un abbassamento vero dello stesso tipo dà 202, che è corretto.
- Causa: `comparison-service.ts:88` decide se il valore si abbassa senza guardare il tipo.
- Test: `[DIFETTO T-219]`.

**T-220 (Media), Iniziative: chi riscrive il beneficio lo misura**
- Passi:
  1. Marco crea un'iniziativa e un beneficio.
  2. Laura riscrive definizione e obiettivo del beneficio (200), poi ne registra il valore di partenza (200; atteso 403).
  3. Chiara sovrascrive il valore già registrato (200; atteso 409).
  4. In più, il CAIO modifica la bozza altrui (200). Che poi la approvi non è provato: la presentazione è bloccata dal requisito delle otto voci di costo.
- Test: `[DIFETTO T-220]`.

**T-221 (Media), Relazione al vertice: l'origine di chi prepara rivede**
- Passi:
  1. Fabio invita una persona; Roberto, con il secondo fattore, conferma la nomina a Compliance.
  2. La persona prepara una relazione con una decisione richiesta e la presenta.
  3. Fabio la rivede: risposta 200.
- Il contratto (SoD-BRD-1) dice: «chi ha preparato (o una sua origine) → 403».
- Causa: le regole SoD-BRD-1 e SoD-BRD-2 usano `withOrigins`, che allarga solo ai **discendenti** delle parti, non a chi le ha create.
- La stessa cosa è stata vista sul seed, aggiungendo l'origine nel database.
- Test: `[DIFETTO T-221]`. Gira solo nell'ambiente d'attacco **senza** `-QueueOnly`, perché serve il collegamento d'invito.

**T-222 (Bassa), E-mail: manca l'avviso di sicurezza**
- L'amministratore azzera il secondo fattore di Marco (204). Marco non riceve né notifica né e-mail in coda.
- L'avviso è la difesa della persona contro chi ne prende l'account.
- Test: `[DIFETTO T-222]`.

**T-223 (Bassa), Collegamenti: creati con la sola intestazione dimostrativa**
- `POST /integrations` con `X-Demo-User` e senza sessione risponde 201.
- La gestione delle persone, invece, rifiuta quell'intestazione e chiede una sessione recente.
- Vale solo con la modalità dimostrativa accesa.
- Test: `[DIFETTO T-223]`. Si salta quando l'invio verso l'esterno è spento.

**T-224 (Bassa), Usi non autorizzati: codici di seguito fissi nel seme**
- Il seme crea le segnalazioni con codici fissi e pubblici (`DEMO-SA01-ANON-CODE`, `DEMO-SA02-SPESE-CODE`).
- Ogni persona collegata di Alfa legge lo stato di quelle segnalazioni.
- Non è un problema con dati veri. Lo diventa in una dimostrazione pubblica che usa il seme così com'è.

### 0.4 Che cosa regge

**Collegamenti con la chat**
- Rifiutati: indirizzi IP scritti per esteso, credenziali nell'indirizzo, porte, IPv6 e forme miste, punycode e caratteri a larghezza piena, indirizzi privati o riservati. Prova unitaria sulla matrice SSRF e prova vera.
- L'indirizzo rifiutato non torna nell'errore.
- Il segreto non compare in: elenco, scheda, registro, `security_events`, attività, notifiche, consegne, `job_item_failures`, log del server. Nel database è cifrato.
- `GET …/destination` risponde 405.
- Chi chiede l'approvazione non approva (SoD-COL-1); l'assegnatario sì.
- Aggiungere un avviso o cambiare indirizzo dopo l'approvazione riporta il collegamento in bozza.
- Beta riceve 404.

**E-mail**
- Invito ordinario in coda: `deliveredTo: 'email'` e `link: null`.
- La coda contiene il token solo cifrato (`secret_enc`); nessun collegamento nel registro.
- «Password dimenticata» risponde uguale per indirizzi esistenti e inesistenti: corpo, stato, tempi (mediane 12,6 e 12,8 ms) e limite (5 richieste, poi 429 per entrambi).
- Le preferenze di un'altra persona danno 400.
- Un nome con a capo e «Bcc:» viene accettato e salvato così com'è. Gli oggetti delle e-mail sono modelli fissi, quindi l'iniezione di intestazioni non è dimostrata; conviene comunque rifiutare i caratteri di controllo.

**Usi non autorizzati**
- La segnalazione anonima salva `reporter_id` nullo, il solo giorno (`received_on`) e non è rilasciata fino al giorno dopo.
- Nessuna voce nel registro né negli eventi di sicurezza.
- Il codice di seguito ha 260 bit, funziona solo intero e un'altra organizzazione non lo usa.
- I conteggi mostrati al dipendente sono i casi aperti, non le persone.

**Confronto**
- I ruoli operativi (Marco, Davide, Paolo) ricevono 403.
- La risposta di Beta non contiene identificativi di Alfa.

**Isolamento e accesso**
- Tutte le rotte nuove, senza autenticazione, rispondono 401.
- Beta riceve 404 o `MODULE_INACTIVE` sugli oggetti di Alfa (prove di sola lettura).

### 0.5 Numeri e modello finto

Esecuzioni complete con l'ambiente standard. Prima di ogni esecuzione il seed è stato rifatto, il modello finto è passato da 0 a 1 e l'istanza aveva 0 connessioni esterne.

| Seme | Esito | Durata | «fetch failed» |
|---|---|---|---|
| 1111 | 600 passati, 14 saltati, 0 falliti su 614 | 1001 s | 0 |
| 2222 | 600 passati, 14 saltati, 0 falliti | 844 s | 0 |
| 3333 | 600 passati, 14 saltati, 0 falliti | 823 s | 0 |

Questi numeri sono stati misurati prima dell'aggiunta di `v26`. L'esecuzione con `v26` incluso è in §0.5-bis.

**§0.5-bis, esecuzione completa con `v26`.** Ambiente standard, seme 4444, 971 s, 0 «fetch failed». Su 624 test: 600 passati, 17 saltati, 7 falliti.

I 7 falliti:
- **2 sono un artefatto dell'esecuzione:** `v21` T-171 e `v22` T-173.
  - La suite era partita dalla stessa shell che aveva avviato l'istanza, quindi con le sue variabili (per esempio `EMAIL_TRANSPORT=off`). Le prove di configurazione «in produzione» le ereditano e la partenza con i valori predefiniti viene rifiutata.
  - Rilanciati da una shell pulita, sono passati tutti e due.
- **3 erano limiti del test `v26`:** con il modulo spento la creazione risponde `MODULE_INACTIVE`, e senza seme non ci sono unità organizzative. Il test è stato corretto in modo che si salti da solo; rilanciato, si salta.
- **2 sono difetti veri, attesi:** T-222 e T-221. Il modulo della relazione al vertice è acceso anche senza il suo seme.

Dopo la correzione, `v26` nell'ambiente standard dà 2 falliti (T-221, T-222), 2 passati e 6 saltati. La suite completa non è stata rieseguita dopo la correzione.

`v26` nell'ambiente d'attacco:
- con `-QueueOnly`: 5 falliti (i `[DIFETTO]`), 4 passati, 1 saltato (T-221, che ha bisogno del collegamento);
- senza `-QueueOnly`: T-221 fallisce come atteso.

### 0.6 Codice letto

- **Parte A:** `domain/origins.ts`, `domain/role-governance.ts`, `routes/users-admin.ts`.
- **Collegamenti:** `connections/destination.ts`, `transport.ts`, `config.ts`, `service.ts`, `routes/connections.ts`.
- **E-mail:** `email/config.ts`, `email/outbox.ts`.
- **Funzioni nuove:** `domain/policy.ts` (relazione e `withOrigins`), `comparison-service.ts`, `routes/comparison.ts`, `routes/initiatives.ts`, `routes/shadow.ts`, `routes/culture.ts`, `routes/board-report.ts`.

### 0.7 Non provato, o visto solo nel codice

Le voci seguenti vengono dalla lettura del codice fatta da un aiutante e **non sono state confermate dall'esterno**. Vanno trattate come ipotesi da riprovare, non come difetti.

**Cultura**
- Il ritiro di un'esperienza si vede subito, all'ora.
- Il registro conserva per sempre un riferimento all'autore, contro la promessa dei 24 mesi.
- Chi verifica riceve un codice d'errore diverso secondo il caso (FORBIDDEN o SEGREGATION_OF_DUTIES).
- La sostituzione di un questionario permette di ricavare risposte per differenza.
- Non provati: l'interruttore del questionario senza il DPO, la persona che è insieme responsabile e autrice.

**Usi non autorizzati**
- Conteggi esatti sotto la soglia K=5.
- Eventi dei casi nel registro dell'organizzazione, contro SH.9: nel seme non compaiono, ma il flusso dei casi non è stato percorso.
- Il codice di seguito sta nel percorso dell'indirizzo, con un'impronta sha256 senza sale. È lungo, quindi il rischio è basso.

**Catena e firma**
- `app.chain_hash` impostabile da `agh_app`; gli algoritmi restano forti.
- Una testa firmata vecchia si può ripresentare: manca un controllo di freschezza.
- La catena degli eventi senza organizzazione non è firmata.
- Il controllo «dentro il progetto» della chiave ML-DSA non usa `realpath`.

**Funzioni del database chiamabili da `agh_app`**
- `agh_comparison_snapshot_write` accetta numeri arbitrari, anche la riga del trimestre in corso prima del lavoro programmato.
- `agh_record_appointment` accetta `via` e `waiting_until` arbitrari.
- `agh_record_origin` accetta una data `p_at` all'indietro.

**Altro**
- Eventi di sicurezza: ruoli e vista del vertice non provati dall'esterno.
- Invio doppio con più lavoratori: non provato.
- Esistenza di un indirizzo in un'altra organizzazione tramite `POST /users` 409: non provata.
- Relazione al vertice: la cronologia espone richieste ritirate prima dell'invio; in modalità ridotta la stessa persona rivede e approva, cosa che il contratto ammette.
- `POST` su oggetti di Alfa da parte di Beta con corpi validi: la validazione viene prima del controllo dell'organizzazione, quindi le prove hanno dato 400. L'isolamento in scrittura è provato solo per i collegamenti.

---

## 0.S Diciannovesima riprova, mirata (contratti 0.10.1, auth-0.1.10, openapi 0.19.0, migrazioni 0037 e 0038)

Istanza 3100 su `agh_sec` con 39 migrazioni (fino a `0038_role_governance.sql`), seed di base, della sorveglianza e delle verifiche, rifatti prima di ogni esecuzione.
- **Modello finto prima di ogni prova e di ogni esecuzione.** Il racconto di prova del Wizard porta il contatore del modello finto (porta 3199) da 0 a 1; il processo dell'istanza ha 0 connessioni verso indirizzi non locali.
- **Codice letto (senza fidarsi del rapporto dello sviluppatore):**
  - `domain/role-governance.ts`, `routes/users-admin.ts`;
  - `drizzle/0037_generated_texts.sql`, `drizzle/0038_role_governance.sql`;
  - `util/dates.ts` (`COMPUTED_TEXT_KEYS`, `elideDeep`), il gancio in `app.ts`, `audit/chain.ts` (`verifyChainSegmented`).
- **Prove manuali:** p140–p147 in `tests/.sec-env` (cancellate), con sessioni vere (secondo fattore per l'amministratore e per le persone create), e SQL come `agh_app` e come proprietario in transazioni annullate.
- **Test:** `tests/specs/v25-users-roles.test.ts` riscritto. Il vecchio `[DIFETTO T-210]` falliva solo perché ora `link` è `null` per i ruoli di governo: **lo sviluppatore ha ragione, quel fallimento era atteso**. Il test non è stato ammorbidito: è diventato il `[controllo] T-210 riprova` (nessun collegamento a chi propone, neppure col reinvito; chi propone non conferma; conferma e rifiuto in corsa: uno solo vince; niente collegamenti in `/role-proposals`) e gli attacchi al flusso nuovo sono quattro `[DIFETTO]` (T-215…T-218).
- **Correzione chiesta dallo sviluppatore:** `tests/scripts/sec-env.ps1 stop` ora ferma il PID salvato solo se è un `node.exe` con il `tsx` del backend e `src/server.ts` nella riga di comando, nato nei secondi in cui è stato scritto il file del PID; altrimenti avvisa e non ferma nulla. Provato con il PID di un processo estraneo: rifiutato, istanza rimasta attiva.

### 0.0 Giudizio d'insieme

**Solido: no. Il test esterno non può ancora partire.**

Il caso provato nel giro 18 è chiuso davvero: chi crea o nomina un CAIO non riceve più il collegamento, la nomina aspetta una seconda persona, chi propone non conferma, la corsa conferma/rifiuto ha un solo vincitore, e il collegamento non compare in elenchi, avvisi, registro o errori. Anche T-211, T-212 e T-213 sono chiusi.

La regola nuova, però, protegge solo la porta su cui è stata montata. Le altre restano aperte:
- **T-218 (Alta):** nei dati di prova la sola seconda persona è il vertice. L'amministratore chiede per lui un collegamento di accesso: non c'è nessun altro che possa confermare, quindi il collegamento torna all'amministratore. Con quello imposta la password del vertice, accede come lui e conferma le proprie proposte. Anche l'azzeramento del secondo fattore del vertice è immediato. La regola dei due è aggirata per intero.
- **T-215 (Alta):** l'invito di un ruolo ordinario torna ancora a chi invita, e la parte in causa ereditata vale solo per le nomine «di governo». Il calzino Security approva una prova dell'impiego del suo creatore.
- **T-216 (Media):** l'eredità vale per un anello solo. Con due nomine in fila, ciascuna confermata dal vertice in buona fede, la riduzione sull'impiego di Fabio la decide la persona all'ultimo anello.
- **T-217 (Media):** quando l'unica seconda persona ammessa è anche la persona interessata, o è disattivata, il cambio si applica subito con il solo periodo di attesa. Da quel momento l'organizzazione vive in modalità «nessuna seconda persona».

### 0.1 Stato

| Voce | Esito |
|---|---|
| T-210 (Alta) | **Chiuso per il caso del giro 18** (CAIO creato o nominato: il collegamento non torna, serve la conferma, la parte in causa si eredita per un anello). Aggirato per altre strade: T-215, T-216, T-217, T-218. |
| T-211 (Media) | **Chiuso.** Titolo e nota di una prova tornano come scritti; le voci del registro tornano identiche al database (9 su 9 confrontate, 0 differenze). `0037` tocca solo testi generati dal server (`tasks`, `notifications`), mai `audit_events`. Debito in §0.6. |
| T-212 (Bassa) | **Chiuso.** Elena da auditor a Compliance: le verifiche in fase di seguito e sui criteri sono sospese. |
| T-213 (Bassa) | **Chiuso.** Il responsabile dell'impiego che sollecita l'auditor riceve 403 con un messaggio chiaro (SoD-AUD-11); il testo libero è rifiutato (400), restano solo frasi predefinite. |
| T-214 (Bassa) | **Chiuso in parte.** I cambi di ruolo e di amministratore fatti dal database con i parametri impostati a mano ora lasciano l'evento `db.role_or_admin_changed`. Residui in §0.5. |
| Tetto del contatore (giro 18) | **Chiuso.** Un terzo aumento di +10 nella stessa transazione è rifiutato (limite 20). |
| **T-215 (Alta)** | **Nuovo** (§0.2). |
| **T-216 (Media)** | **Nuovo** (§0.2). |
| **T-217 (Media)** | **Nuovo** (§0.3). |
| **T-218 (Alta)** | **Nuovo** (§0.3). |

### 0.2 Flusso nuovo dei ruoli: che cosa regge e che cosa no

**Regge (provato con sessioni vere):**

| Attacco | Esito |
|---|---|
| Fabio crea un CAIO con `POST /users` | 201, `link: null`, `deliveredTo: 'confirmer'`, stato `pending_confirmation`. |
| Fabio chiede di nuovo il collegamento (`POST /users/:id/invite`) per quella persona | Nessun collegamento (resta in attesa di conferma). |
| Fabio conferma la propria proposta | 403. |
| Conferma e rifiuto in parallelo (Roberto) | Uno 200 e uno 409 `ROLE_PROPOSAL_DECIDED`; il ruolo è coerente con l'esito. |
| Una persona nel periodo di attesa conferma o decide | 403. |
| Il collegamento cercato in `/role-proposals`, negli avvisi, negli eventi del registro, nelle risposte d'errore | Mai presente. La risposta di conferma di un cambio di ruolo non ha collegamento; quella di un invito ce l'ha solo per chi conferma (evento `auth.invite_shown_to_confirmer`). |
| Fabio nomina CAIO Giulia (Roberto conferma); Paolo chiede una riduzione su SmartHub; Giulia prova a deciderla | La riduzione va a Roberto, non a Giulia: la parte in causa ereditata (un anello) vale nell'assegnazione. Giulia riceve 403 perché non è l'assegnataria; il controllo dell'eredità al momento della decisione non è provato a parte. |

**T-215 (Alta): il calzino con ruolo ordinario.**
1. Fabio (amministratore, CAIO e responsabile di SmartHub) invita «Aaron Abate» con ruolo Security (`POST /users`). Il collegamento torna a lui (`deliveredTo: 'inviter'`): imposta la password e il secondo fattore e accede.
2. Marco carica una prova su un controllo di SmartHub.
3. Il calzino chiama `POST /evidence/:id/review` con `outcome: 'approved'`: **200**, la prova è approvata.
4. Perché: l'invito ordinario non è una «nomina» (`role_appointments` registra solo `two_person` e `waiting_period`) e la parte in causa non si eredita; il ruolo Security basta per rivedere le prove.

Test: `[DIFETTO T-215]` in `v25`.

**T-216 (Media): la catena a due anelli.**
1. Fabio propone l'amministrazione per il calzino Aaron; Roberto conferma (in buona fede: è un amministratore in più).
2. Il calzino, ora amministratore, invita «Abele Abba» con ruolo ordinario (il collegamento torna a lui) e lo propone CAIO; Roberto conferma.
3. Paolo chiede una riduzione su SmartHub: Abele la approva (200).
4. Perché: `withInheritedParties` guarda solo `appointed_by ∩ parti dirette`; Abele è stato nominato dal calzino, che non è parte diretta.

Gravità Media e non Alta perché servono due conferme del vertice. Ma la seconda è una nomina chiesta da un amministratore regolarmente confermato, e niente dice al vertice da chi è stato creato l'amministratore. Test: `[DIFETTO T-216]`.

### 0.3 Quando manca la seconda persona

**T-218 (Alta): il collegamento dell'unico che può confermare.**
1. Nei dati di prova le persone che possono confermare sono gli amministratori e il vertice attivi, esclusi chi propone e la persona interessata: per le proposte di Fabio resta solo Roberto.
2. Fabio chiama `POST /users/<Roberto>/invite`. Roberto è un ruolo di governo, quindi parte una proposta. Ma la persona interessata è Roberto stesso, e nessun altro può confermare: la proposta si applica subito e il collegamento (`purpose: 'reset'`) **torna a Fabio**.
3. Fabio imposta la password di Roberto, accede come lui (Roberto non ha il secondo fattore nei dati di prova; se l'avesse, `POST /users/:id/mfa/reset` lo azzera subito, senza seconda persona), propone Chiara CAIO e **conferma come Roberto: 200**.
4. In una organizzazione con più seconde persone serve un passo in più (le si toglie una alla volta), ma il caso di prova è proprio quello del seed: un amministratore e un vertice.

Il test `[DIFETTO T-218]` non usa il collegamento (cambierebbe la password di Roberto per gli altri file): controlla solo che torni a Fabio e sia valido. Rimedio: un collegamento o un azzeramento del secondo fattore per chi può confermare non torna mai a chi lo chiede; se manca una seconda persona, si consegna all'interessato fuori banda o resta in attesa.

**T-217 (Media): l'unica seconda persona tolta o disattivata.**
1. Fabio propone Roberto da vertice a Compliance (`acknowledgeUncovered`): l'unico che potrebbe confermare è Roberto, che è la persona interessata. La proposta **si applica subito**.
2. In alternativa, Fabio disattiva Roberto (204, con l'avviso `lastOfRole`).
3. Da lì le nomine di Fabio (per esempio Chiara CAIO) tornano 200 `applied`, con `noSecondPerson: true` e il solo periodo di attesa di 72 ore, e il collegamento va a chi propone (`deliveredTo: 'proposer_no_second_person'`).

Test: `[DIFETTO T-217]` (strada della disattivazione, con ripristino).

**Sulla scelta dello sviluppatore (ultimo vertice e ultimo auditor).** Non bloccare la disattivazione dell'ultimo del vertice o dell'ultimo auditor è ragionevole: le persone se ne vanno, e il sistema non deve tenere in ostaggio l'organizzazione. Avvisare prima (`lastOfRole`), chiedere la conferma esplicita per il cambio di ruolo (`409 LAST_OF_ROLE_WARNING`) e lasciare un evento e un avviso urgente dopo è il comportamento giusto. **Da esperto la ritengo corretta, a una condizione:** togliere l'ultima seconda persona non deve far passare l'organizzazione, in silenzio, alla modalità «nessuna seconda persona» per le nomine dell'amministratore che l'ha tolta (T-217). In quello stato le nomine di governo dovrebbero restare in attesa finché non c'è di nuovo una seconda persona. In alternativa, la rimozione dell'ultima seconda persona passa essa stessa da una conferma.

**Altro osservato (Bassa, da valutare):** Roberto conferma le proposte con una sessione di sola password. Il secondo fattore non è chiesto a chi conferma un ruolo di governo, e nel seed il vertice non ce l'ha. La conferma vale quanto la password del vertice.

### 0.4 Periodo di attesa e parte ereditata

- Il periodo di attesa vale: una persona nominata senza seconda persona non decide né conferma per 72 ore (403). Gli orari sono calcolati con l'orologio dell'applicazione (data di riferimento), coerenti tra nomina e controllo.
- L'eredità vale per un anello e solo per le nomine `two_person` e `waiting_period` (T-215, T-216). Non c'è scadenza dopo 12 mesi provata (non si può far passare il tempo sull'istanza).
- Le proposte non scadono: `role_proposals` non ha una colonna di scadenza; una proposta dimenticata si può confermare mesi dopo (debito).

### 0.5 T-214, residui (Bassa)

Provato come proprietario e come `agh_app`, in transazioni annullate:
- un `INSERT` di una persona già CAIO (anche nel tenant Beta, impostando a mano `app.tenant_id`) non lascia alcun evento: il trigger c'è solo per `UPDATE OF role` e per `is_admin`;
- l'evento dice sempre «utente del database: agh_owner» (la funzione è `SECURITY DEFINER`) e «dal punto unico» quando il parametro lo imposta `agh_app` a mano; l'autore si prende da `app.user_id`, che si può falsificare;
- `agh_app` può inserire a mano righe in `role_appointments` (la provenienza delle nomine, base della parte ereditata).

Restano coperti dal fatto che servono le credenziali `agh_app` (§0.R.5).

### 0.6 Testi in uscita (T-211): debito

- `presentation` toglie dai titoli scritti dalle persone le stringhe che sembrano codici: «ticket INC-2031-007» diventa «ticket». Non è nel registro (che torna identico), ma è testo di una persona cambiato in una vista.
- I riassunti memorizzati del registro elidono le date dentro i titoli altrui: «del 8 marzo» diventa «dell’8 marzo» (scritto così dal server al momento dell'evento, quindi coerente con la catena).

### 0.7 Catena senza lock e tetto degli eventi

- La verifica quotidiana è ora a segmenti, fuori dalla transazione del tenant, e riprende da `event_chain_progress`. `agh_app` può scrivere in `event_chain_progress`: spostando in avanti il punto di ripresa salta la verifica di una parte della catena. Una ripresa è registrata come verifica completa (debito, Bassa).
- Il tetto di 20 aumenti per transazione regge.

### 0.8 Numeri e modello finto

Tre esecuzioni complete della suite nera (`npx vitest run --sequence.seed=N`), ognuna dopo seed nuovo e prova del modello finto (contatore 0 → 1, 0 connessioni esterne):

| Seme | File | Test | Durata |
|---|---|---|---|
| 1111 | 40 passati, 1 fallito | 596 passati, **4 falliti**, 14 saltati (614) | 1096 s |
| 2222 | 40 passati, 1 fallito | 596 passati, **4 falliti**, 14 saltati (614) | 872 s |
| 3333 | 40 passati, 1 fallito | 596 passati, **4 falliti**, 14 saltati (614) | 894 s |

- I 4 falliti sono sempre e solo `[DIFETTO T-215]`, `[DIFETTO T-216]`, `[DIFETTO T-217]` e `[DIFETTO T-218]` di `v25`: nessuna regressione.
- 14 saltati, come atteso. Nessun «fetch failed».
- **Modello finto:** nessuna chiamata al modello vero in tutto il giro.

### 0.9 Non provato

- Il limite degli inviti (10 all'ora per amministratore, 50 al giorno per organizzazione): non provato per non disturbare gli altri test.
- `409 ROLE_CHANGED` (cambio di ruolo in corsa con una decisione).
- La scadenza dell'eredità dopo 12 mesi.
- `deciderRoleNote` via HTTP.
- La verifica della catena su grandi volumi.
- Il gancio dei testi su tutte le viste: confrontate le prove, il registro e i titoli; non tutte le risposte.

## 0.R Diciottesima riprova (contratti 0.9.9 e 0.10.0, auth-0.1.9, openapi 0.18.0, migrazioni 0032–0036)

Istanza 3100 su `agh_sec` con 37 migrazioni applicate (fino a `0036_users_invite_role.sql`), seed di base, della sorveglianza e delle verifiche.
- **Modello finto prima di ogni test.** Dopo `/__reset`, il racconto di prova del Wizard porta il contatore da 0 a 1; il server non ha connessioni esterne. Verifica ripetuta prima di ogni esecuzione.
- **Codice letto:**
  - `routes/users-admin.ts`, `domain/role-change.ts`, `domain/nudge.ts`, `text/glossary.ts`;
  - il gancio `preSerialization` in `app.ts`;
  - `audit/chain.ts`, `db/client.ts`;
  - `drizzle/0032_t209.sql` e `0036_users_invite_role.sql`.
- **Prove manuali:**
  - p130–p138 in `tests/.sec-env` (cancellate), con sessioni vere dell'amministratore (secondo fattore);
  - SQL come `agh_app` in transazioni annullate.
- **Test nuovi:** `tests/specs/v25-users-roles.test.ts`. Aggiornato `v14` (la banca si legge dal server).

### 0.0 Giudizio d'insieme

**«Solido» non regge più per la superficie nuova; il resto regge.** T-209 è chiuso, così come la catena, i solleciti, l'invito in sé (409 identico, collegamento monouso) e l'elenco degli incidenti.

Il cambio di ruolo e l'invito, però, aprono un varco che aggira il lavoro di sedici giri sulla parte in causa: **T-210 (Alta)**. Un amministratore che è parte in causa:
- si crea un CAIO «fantoccio»: il collegamento d'invito torna a lui, e lui imposta la password e il secondo fattore;
- oppure nomina CAIO una persona di comodo;
- in entrambi i casi la riduzione della tutela sul **suo** impiego va a quella persona, che la approva; il vertice non riceve alcun avviso.

C'è anche **T-211 (Media)**: il gancio dei testi in uscita riscrive ciò che hanno scritto le persone e le voci del registro.

La superficie nuova **non è all'altezza del resto**. Serve una riprova mirata dopo la correzione di T-210 e T-211, prima del test esterno.

### 0.1 Stato

| Voce | Esito |
|---|---|
| T-209 (Media) | **Chiuso.** I miei due passi ora falliscono (§0.5). |
| **T-210 (Alta)** | **Nuovo.** Parte in causa che decide tramite una persona nominata o creata da sé (§0.2). |
| **T-211 (Media)** | **Nuovo.** Testi scritti dalle persone e voci del registro riscritti in uscita (§0.6). |
| T-212 (Bassa) | **Nuovo.** Da auditor a ruolo operativo: resta a guidare la verifica in fase di seguito (§0.3). |
| T-213 (Bassa) | **Nuovo.** Il responsabile dell'impiego verificato sollecita l'auditor, con un messaggio (§0.4). |
| T-214 (Bassa) | **Nuovo.** I vincoli del DB su ruolo, tenant e amministratore valgono solo per chi non imposta da sé i parametri: con le credenziali `agh_app` il ruolo e il flag di amministratore cambiano senza evento (§0.5). |
| Test `v14` sulla banca | Aggiornato: legge la versione corrente da `GET /catalog/wizard-bank`. |

### 0.2 Cambio di ruolo come arma (T-210)

**Passi, provati (Fabio è CAIO, amministratore e responsabile di SmartHub, quindi parte in causa):**

| # | Prova | Esito |
|---|---|---|
| A | Senza nomine, una riduzione di gravità su SmartHub chiesta da Paolo | Va al vertice (Roberto), come riserva. |
| B | Fabio nomina CAIO Giulia (`POST /users/:id/role`), poi una nuova riduzione su SmartHub | Va a Giulia, che approva (200). Fabio la rimette responsabile d'impiego. |
| C | Fabio crea «Mario Bianchi» CAIO (`POST /users`), usa il collegamento ricevuto nella risposta, imposta password e secondo fattore, accede con una sessione vera | La riduzione su SmartHub va al fantoccio, che la approva: S1 → S4. |

- Avvisati, in B e C: solo le persone che hanno cambiato ruolo. Nessun avviso al vertice o agli altri CAIO. Restano gli eventi `user.created`, `auth.invite_issued` e `user.role_changed`.
- **Gravità Alta.** Il presupposto è legittimo: un amministratore che sia anche parte. Nel seed lo è il CAIO stesso.
- **Rimedio proposto (uno o più):**
  - chi è stato creato, o ha ricevuto un ruolo di governo (CAIO, vertice, Compliance, auditor), da una persona che è parte in causa è parte in causa anch'egli per le decisioni di quella persona (provenienza della nomina);
  - la nomina a un ruolo di governo richiede la conferma di un secondo (vertice o altro CAIO);
  - avviso al vertice e agli altri CAIO per ogni persona nuova e ogni cambio di ruolo;
  - il collegamento d'invito per i ruoli di governo non torna all'amministratore, ma va per posta all'interessato.

**Altre prove sul cambio di ruolo:**

| Prova | Esito |
|---|---|
| Chi decide passa a un ruolo non ammesso | La riduzione decade (lato prudente); le altre attività sono segnalate «manca chi può farlo». Si possono far decadere a piacere le riduzioni in sospeso (lato prudente: resta la tutela). |
| Chi ha chiesto diventa CAIO | Non decide la propria richiesta (403). |
| `X-Demo-User` | 403. |
| Il proprio ruolo | 409. |
| Persona di Beta | 404. |
| Ultimo CAIO | 409 `LAST_CAIO`. |
| Chi diventa auditor ed è responsabile di un impiego | 409 `ROLE_CHANGE_BLOCKED`. |
| Ultimo vertice (Roberto → Compliance) | 200, senza avvisi: l'organizzazione resta senza vertice (debito). |
| Unico auditor (Elena → Compliance) | 200. Una verifica sospesa, l'altra no (T-212). |
| Due cambi in parallelo sulla stessa persona | Entrambi 200; due eventi coerenti (security, poi procurement); ruolo finale coerente. |
| Ping-pong con un secondo amministratore (flag messo dal proprietario) | Ogni cambio lascia l'evento; le sessioni della persona si chiudono (la sessione di Fabio, cambiato da Laura, risponde 401); nessun avviso a chi governa. |
| Persona invitata e mai entrata | Il cambio è ammesso. |

### 0.3 T-212 (Bassa): l'auditor diventato Compliance resta a capo della verifica in fase di seguito

- **Passi:**
  1. Elena, unica auditor, guida due verifiche;
  2. l'amministratore la passa a Compliance.
- **Effetto:**
  - la verifica senza relazione viene sospesa;
  - quella in `follow_up` (relazione emessa) resta guidata da Elena, che non è più auditor, e non c'è nessun altro auditor attivo;
  - la verifica non è né passata né sospesa, e nessuno è avvisato.
- **Rimedio:** trattare anche la fase di seguito (sospendere, o passare a un altro auditor).

### 0.4 Sollecito

| Prova | Esito |
|---|---|
| Sollecito sulla propria attività | 403 |
| Persona che non vede l'attività | 404, come un'attività inesistente o di Beta |
| Attività chiusa | 409 |
| Secondo sollecito entro 24 ore, anche da un altro | 409 `NUDGE_TOO_SOON` |
| Tetto per persona | Al quarto, 409 |
| Tetto giornaliero | All'undicesimo, 409 |
| Messaggio | Salvato e mostrato identico |

- **T-213 (Bassa):** il responsabile dell'impiego sotto verifica sollecita l'auditor sul passo di seguito (`audit_step_follow_up`), con un messaggio suo (201). È una pressione di chi è verificato su chi verifica. Rimedio: escludere le attività delle verifiche indipendenti dal sollecito di chi è verificato (resta a CAIO e Compliance).
- **Debito:** il primo sollecito blocca per 24 ore anche quelli degli altri (anche del CAIO).

### 0.5 T-209 e il database (come `agh_app`)

**T-209 è chiuso:**
- `last_at` all'indietro: rifiutato;
- vecchia funzione di chiusura: permesso negato;
- `security_events_retention_purge()`: elimina 0 righe;
- INSERT retrodatato: rifiutato;
- `user_agent`: rifiutato;
- `security_retention_settings`: permesso negato, sia in scrittura sia in inserimento.

**Restano:**
- il contatore sale di 10 per istruzione, ma senza limite per transazione (100 istruzioni: +1000; debito);
- **T-214 (Bassa):**
  - con `set_config('app.role_change','on')` fatto da `agh_app`, un `UPDATE users set role='caio'` passa senza alcun evento;
  - `UPDATE auth_accounts set is_admin = true` passa;
  - con `set_config('app.tenant_id', <Beta>)` si inserisce un CAIO in Beta.

  È lo stesso presupposto del rischio residuo accettato (le credenziali dell'applicazione), ma la dichiarazione «solo dal punto unico» vale solo contro gli errori del codice. Rimedio: un trigger che scriva nel registro (catena) ogni cambio di `users.role` e `auth_accounts.is_admin`, qualunque sia la via.

**Durata delle transazioni:**
- i limiti (30 s, 10 s, 60 s) valgono per il pool dell'applicazione, non per il CLI della catena né per `jobs/run-deadlines.ts`;
- la verifica quotidiana della catena è l'ultima sezione della stessa transazione del tenant, dopo che il giro ha scritto eventi: tiene il lock della catena per tutta la verifica;
- misurato: 776 righe in 44 ms, cioè circa 0,06 ms a riga. Sopra circa 200.000 eventi la verifica supera i 10 s di `lock_timeout` e, durante il giro, le scritture del registro di quel tenant falliscono (rischio residuo, Bassa).
- Rimedio: verificare in una transazione propria, senza eventi scritti prima.

### 0.6 Gancio dei testi in uscita (T-211, Media)

| Dove | Esito |
|---|---|
| Titolo di un incidente (oggetto con i marcatori) | Resta identico. |
| Motivazioni (`rationale`) | Restano identiche. |
| Sollecito (messaggio salvato e nell'avviso) | Resta identico. |
| Wizard e catalogo | Esclusi. |
| **Prova (evidenza): titolo e nota di Paolo** | «Report al board: evidenza del ticket INC-2031-007 (SoD-RED-1), il sistema Alfa» torna come «Relazione al vertice: prova del ticket, l'impiego Alfa». |
| **Registro (`/audit-trail`)** | 7 voci su 7 di un incidente differiscono da ciò che è salvato e firmato dalla catena. Il codice viene tolto («Informazione al vertice: · SmartHub Assist») e un nome di persona cambia («Sec Board» → «Sec Vertice»). |

- **Effetto:**
  - ciò che l'auditor legge non è ciò che è registrato;
  - chi ricalcola un'impronta dalla risposta non ritrova la catena;
  - una nota o un nome scritti da una persona appaiono falsati.
- **Rimedio:** applicare il glossario solo ai testi generati dal server (con un elenco positivo di campi per oggetto), mai a `summary` del registro, `note`, `title` di prove, documenti e attività che riportano testo altrui, né ai nomi.
- **Costo:** `/audit-trail` con limite 200 risponde 400 (il massimo è più basso); le risposte misurate restano sotto i 30 ms.

### 0.7 Invito

| Prova | Esito |
|---|---|
| 409 per un indirizzo esistente in Alfa, in Beta, con maiuscole | Stesso corpo; mediane 20,8 e 21,8 ms. |
| `Host` e `X-Forwarded-Host` avvelenati | Il collegamento usa `AUTH_PUBLIC_BASE_URL`. |
| Token | 32 byte casuali, salvato solo come hash; non compare nel registro né negli eventi di sicurezza. |
| Reinvito | Annulla il precedente (404). |
| Riuso del collegamento | Rifiutato. |
| Token inventato | 404. |
| Campo `isAdmin` o ruolo `admin` | 400. |
| E-mail con omoglifo cirillico | 400. |
| `X-Demo-User` | 403. |
| Persona di Beta | 404. |
| Primo accesso di un CAIO invitato | Chiede l'attivazione del secondo fattore. |

- **Debito:**
  - 25 inviti di seguito, tutti 201 (nessun limite oltre al limite generale delle richieste);
  - inviti come CAIO e vertice ammessi senza conferma (vedi T-210).

### 0.8 Elenco degli incidenti

- 13 incidenti, 55 controlli (segnalante, gestore, responsabile, chi ha un'attività aperta): ogni persona coinvolta vede in elenco tutti gli incidenti aperti.
- Le uniche assenze sono un incidente chiuso, nascosto dal filtro predefinito `status=open` (il dettaglio risponde 200), e la persona fantoccio disattivata.
- Chi non è coinvolto (Chiara, Davide) vede 0 incidenti e riceve 404 sul dettaglio.

### 0.9 Numeri e modello finto

- **Tre esecuzioni complete** su seed pulito (seed ricaricato prima di ognuna):

  | Seme | Passati | Saltati | Falliti | Durata |
  |---|---|---|---|---|
  | 1111 | 594 | 14 | 2 | 789 s |
  | 2222 | 594 | 14 | 2 | 730 s |
  | 3333 | 594 | 14 | 2 | 628 s |

  Su 610 test in 41 file. I 2 falliti sono sempre e soltanto `[DIFETTO T-210]` e `[DIFETTO T-211]` di `v25` (falliscono finché i difetti restano aperti); nessun «fetch failed».

  Il primo tentativo con il seme 3333 è stato scartato: l'istanza di prova si è fermata senza errori nel log, con poca memoria libera (548 MB), e ha prodotto 530 «fetch failed». Ripetuto su seed ricaricato. Log in `tests/.sec-env/full-run-r18a.txt`, `…r18b.txt` e `…r18c.txt`.
- **Modello finto: nessuna chiamata al modello vero.**

### 0.10 Non provato

- L'autenticazione recente scaduta (più di 5 minuti) su `POST /users` e `/users/:id/role`.
- Il cambio di ruolo durante una decisione in corso (corsa con `POST /tasks/:id/decision`).
- Il passaggio da operativo ad auditor seguito dall'ingresso in una squadra su un impiego toccato (coinvolgimenti dedotti dagli atti).
- Il giro quotidiano vero dopo 0032, e la verifica della catena su catene lunghe (stimata, non misurata).
- I testi «alla fonte» del Wizard (banca 0.3.5, `closure`, «Rimanda all'autore»): fuori dal gancio, ma non riletti.
- `POST /reductions/reopen` una volta ogni 30 giorni (`REOPEN_LIMIT`): dichiarato, non provato.

---

## 0.Q Diciassettesima riprova, mirata e breve (contratti 0.9.8, audit-0.10.2, openapi 0.16.0, migrazione 0031)

Istanza 3100 su `agh_sec` con le migrazioni fino a `0031_t208_chain.sql` (32 applicate), seed di base, della sorveglianza e delle verifiche. Non è un giro completo d'attacco: T-208, la catena delle impronte del registro, `POST /reductions/reopen` e i due test instabili della suite.
- **Modello finto prima di ogni test.** Dopo `/__reset`, la chiamata di prova (racconto del Wizard) ha portato il contatore da 0 a 1; il server non aveva connessioni verso l'esterno. Verifica ripetuta a ogni avvio.
- **Codice letto:** `jobs/isolate.ts`, `routes/audit.ts` (`/audit-chain`, `/audit-chain/head`, `/jobs/failures`), `audit/chain.ts`, `audit/chain-cli.ts`, `drizzle/0031_t208_chain.sql`, `domain/lapse.ts` (`assertCanPropose`, `reopenReduction`), `policy.ts` (`decideReductionReopen`).
- **Prove manuali** p116–p120 in `tests/.sec-env` (cancellate), SQL come `agh_app` in transazioni annullate, `audit:verify` dal CLI vero (con `DOTENV_CONFIG_PATH` verso un file inesistente, così `backend/.env` non viene caricato).

### 0.0 Giudizio d'insieme

**«Solido» regge; il ciclo interno resta chiuso.** T-208 è chiuso. La catena delle impronte resiste a tutti gli attacchi diretti come `agh_app`, tranne uno: **T-209 (Media)**. Con le credenziali dell'applicazione si sposta all'indietro `last_at` degli eventi di sicurezza; poi la chiusura di segmento per conservazione cancella eventi di oggi. La verifica, poi, dice «INTEGRA». Il difetto colpisce solo la catena degli eventi di sicurezza e richiede le credenziali `agh_app` (lo stesso presupposto dei residui accettati nella dodicesima riprova). È però proprio lo scenario contro cui la catena è stata introdotta, quindi va chiuso prima del test esterno o messo nel suo perimetro come difetto noto. La correzione è di poche righe (§0.3). Non serve un altro giro interno completo: basta una riprova di T-209.

### 0.1 Stato

| Voce | Esito |
|---|---|
| T-208 (Bassa) | **Chiuso.** |
| Test instabile `[v22] scritture negate` (`hrMetrics` 404) | **Problema del test, non del backend.** Per contratto (`docs/contratto-api-auth.md`), `POST /users/:id/enable` non restituisce gli incarichi chiusi. Quando `v19` disattiva e riattiva Davide prima di `v22`, Davide non ha più l'incarico. Il test ora lo ricrea (`ensureDavideReviewer()`). |
| Test instabile `[T-173 riprova]` isolato | **Problema del test.** Fallisce solo se `REFERENCE_DATE` è nell'ambiente di chi lancia (lo imposta `sec-env.ps1`). Il backend fa bene a rifiutarla in produzione. Il test ora toglie le variabili del solo sviluppo per la durata della prova. |
| Catena delle impronte | Regge, salvo **T-209 (Media)** (§0.3). |
| `POST /reductions/reopen` | Regge (§0.4). |

### 0.2 T-208: giro isolato per oggetto

- **Dati anomali di tre tipi** nel tenant Alfa: esclusione di una comunicazione inesistente (×41), riduzione di gravità su un incidente inesistente, rinuncia a una penale su una contestazione inesistente. Totale 43 attività aperte. Giro vero (`runDeadlineJob`) su entrambi i tenant a +3 giorni.
- **Esito del giro:** `failed: []`; 8 effetti veri applicati comunque; 42 fallimenti registrati, tutti in Alfa (Beta 0); 42 eventi `job.item_failed`; 903 ms. La rinuncia alla penale non è fallita, perché la contestazione non viene letta in quel ramo.
- **Avvisi:** l'avviso va al CAIO; dopo 3 giri ci sono 3 avvisi, di cui 1 urgente. Tolte le righe anomale, il giro successivo chiude tutti i fallimenti (0 aperti).
- **Contenuto dei messaggi:** sono del tipo «[NOT_FOUND] Comunicazione non trovata» (prima riga, al massimo 200 caratteri). Non contengono query, parametri o dati.
- **`GET /jobs/failures`:**

  | Chi | Risposta |
  |---|---|
  | Fabio (CAIO e amministratore) | 200 |
  | Laura, Elena, Roberto | 403 |
  | Nicola (auditor di Beta) | 403 |
  | Anna (CAIO di Beta) | 200 con 0 voci: nessun dato di Alfa |

- **Debito minore:** `category` è null nelle righe dei fallimenti, e il titolo dell'avviso è generico («attività, attività…»).

### 0.3 Catena delle impronte, attaccata come `agh_app`

| Prova | Esito | Classe |
|---|---|---|
| UPDATE e DELETE su `audit_events` | Rifiutati (permessi). | regge |
| TRUNCATE, disattivazione del trigger, `session_replication_role` | Rifiutati («must be owner» o permesso negato). | regge |
| INSERT con `chain_seq`, `prev_hash` e `hash` scelti | Sovrascritti dal trigger (posizione e impronte calcolate). | regge |
| INSERT diretto di un'àncora | Rifiutato. | regge |
| DELETE diretto di `security_events` | Rifiutato. | regge |
| `security_events_close_segment(now() - 1 day)` | Rifiutato (minimo 30 giorni). | regge |
| Contatore abbassato | Rifiutato dal guard. | regge |
| **`last_at` spostato al 2000, poi `close_segment(now() - 31 days)`** | **Cancellati gli eventi di oggi di entrambe le catene (Alfa e «-»).** Le àncore sembrano una normale chiusura per conservazione; `audit:verify` dice «INTEGRA», uscita 0. | **difetto T-209 (Media)** |
| Contatore gonfiato (+1.000.000), `last_at` nel futuro, `user_agent` da null a un valore | Ammessi: non sono nella riga canonica. Con `last_at` nel futuro il segmento non si chiude più. | rischio residuo / debito |
| 4 sessioni × 150 inserimenti in parallelo sullo stesso tenant | 600 righe in 2,4 s; 0 buchi, 0 doppioni, 0 anelli scollegati. | regge |
| Transazione lunga (8 s) che tiene il lock di catena | Un altro inserimento nello stesso tenant attende 7,9 s; un tenant diverso non attende. Nessun `statement_timeout`, `lock_timeout` o `idle_in_transaction_session_timeout`, né nel codice né sul ruolo `agh_app`. | **rischio residuo (Bassa)** |
| `audit:verify` dopo che il proprietario ha alterato la riga 500 | «ROTTA … alla riga 500: impronta che non corrisponde al contenuto», uscita 2. Ripristinata, «INTEGRA», uscita 0. Intervallo 1–400: integro. Uso errato: uscita 1. | regge |
| Riscrittura coerente dell'intera catena da parte del proprietario | Non rilevabile senza l'impronta di testa esportata (limite dichiarato, anche nella risposta di `/audit-chain`). | rischio residuo dichiarato |
| `GET /audit-chain` e `/audit-chain/head` | Fabio ed Elena: 200. Laura e Roberto: 403. Anna e Nicola (Beta): 200, ma solo le catene di Beta (testa 97 contro 1363 di Alfa). | regge |

**T-209 (Media): la chiusura di segmento cancella eventi di sicurezza recenti.**
- **Prerequisito:** le credenziali `agh_app`.
- **Passi:**
  1. `update security_events set last_at = '2000-01-01';` (il guard controlla solo la riga canonica, che non include `last_at`, e che il contatore non scenda);
  2. `select security_events_close_segment(now() - interval '31 days');` (la funzione sceglie il prefisso in base a `last_at`).
- **Effetto:** sono stati cancellati 2 eventi su 2, entrambi di oggi, in due catene. In più, `agh_app` con il contesto di Alfa aggiorna anche la riga della catena «-», senza organizzazione.
- **Correzione proposta:**
  - nel guard, `NEW.last_at >= OLD.last_at`, con un limite superiore ragionevole (per esempio `<= now() + 1 day`);
  - nella chiusura, considerare chiusa una riga solo se sia `first_at` (canonico) sia `last_at` sono più vecchi del limite.

### 0.4 `POST /reductions/reopen`

Tetto raggiunto con 3 richieste di gravità più bassa respinte, poi 409 `REDUCTION_REPEAT_LIMIT` con `lastTaskId`.

- **Forecast (propone Fabio, CAIO e responsabile dell'incidente):**

  | Chi riapre | Risposta |
  |---|---|
  | Fabio (proponente) | 403 `SEGREGATION_OF_DUTIES` (SoD-RED-3) |
  | Paolo | 403 |
  | Roberto con motivazione corta | 400 |
  | Roberto (vertice; nessun CAIO libero) | 200 |

  Dopo la riapertura, la nuova proposta è accettata (202): il tetto riparte. Ci sono 2 eventi `decision.reduction_reopened` con la motivazione, visibili all'auditor in `/audit-trail`.
- **SmartHub (propone Paolo):** Fabio, parte in causa come responsabile dell'impiego, riceve 403 SoD-RED-3; Paolo riceve 403.
- **Osservazione (debito):** la riapertura si può ripetere subito, senza limite. Ogni volta resta l'evento con chi l'ha fatta e perché.

### 0.5 Numeri e modello finto

- **Tre esecuzioni complete consecutive** su seed pulito, con ordine casuale e semi diversi:

  | Seme | Passati | Saltati | Falliti | Durata |
  |---|---|---|---|---|
  | 1111 | 591 | 14 | 0 | 735 s |
  | 2222 | 591 | 14 | 0 | 690 s |
  | 1796755078723 (quello che falliva nella sedicesima riprova) | 591 | 14 | 0 | 693 s |

  Su 605 test in 40 file, seed ricaricato prima di ogni esecuzione, nessun «fetch failed». Log in `tests/.sec-env/full-run-r17a.txt`, `…r17b.txt` e `…r17c.txt`.
- **Modello finto: nessuna chiamata al modello vero.** Chiave finta e indirizzo locale imposti da `sec-env.ps1`; contatore del finto verificato prima delle esecuzioni; nessuna connessione esterna del server.

### 0.6 Non provato

- L'errore dentro una sezione mensile del giro (per esempio un oggetto anomalo nel giro della relazione periodica): l'isolamento è stato provato sulle decadenze, non sulle sezioni mensili.
- Il giro quotidiano che scrive `audit.chain_broken` (è stata provata la verifica dal CLI, non l'evento e l'avviso del giro).
- La catena con migliaia di eventi (tempo di verifica) e la chiusura di segmento vera a 30 giorni con dati vecchi realistici.
- L'esportazione `audit:head` firmata fuori dal sistema.

---

## 0.P Sedicesima riprova (contratti 0.9.7, audit-0.10.1, openapi 0.15.0)

Istanza 3100 su `agh_sec` con le migrazioni fino a `0030_t207.sql` (31 applicate; colonna `tasks.decider_roles` e trigger `tasks_decider_roles_frozen` presenti), seed di base, della sorveglianza e delle verifiche.
- **Modello finto prima di ogni test.** Dopo `/__reset`, la chiamata di prova ha portato il contatore da 0 a 1; il server non aveva connessioni verso l'esterno. Verifica ripetuta a ogni avvio.
- Memoria libera tra 140 e 150 MB: nessuna caduta, nessun «fetch failed».
- **Codice letto:** `policy.ts` (`DECISION_RULES` con `roles` e `prefer`, `pickTaskDecider`, `admittedDecider`, SoD-RED-2, `decideEvidenceReview`), `lapse.ts` (`assertCanPropose`, `signalInsistence`, accorpamento degli avvisi, `sweepLapses`), `jobs/deadlines.ts`.
- **Prove manuali** p111–p115 in `tests/.sec-env` (cancellate), con la vera rotta dell'amministratore per disattivare e riattivare. SQL come `agh_app` e come proprietario del DB di prova. Giro quotidiano vero con la data spostata.

### 0.0 Giudizio d'insieme

**«Solido»: sì.** **Il ciclo di riprove interne può fermarsi: sì.** Il passo successivo è il penetration test esterno (`07-mandato-pentest-esterno.md`).
- T-206 e T-207 sono chiusi su tutte le varianti provate.
- L'unico difetto nuovo, T-208, è di gravità bassa e non ha una via d'attacco dalle API. È però un rischio di disponibilità da correggere prima dei dati veri, perché ferma tutte le scadenze del tenant.

| Categoria | Che cosa | Che cosa serve |
|---|---|---|
| **Difetti** | **T-208 (Bassa):** un dato anomalo in una proposta da far decadere (qui un'esclusione che punta a una comunicazione inesistente) fa fallire **l'intero giro quotidiano del tenant**: `failed: [Alfa]`, 0 effetti. Si fermano tutte le scadenze, i solleciti, le escalation e le decadenze, finché il dato non si corregge; l'errore resta solo nel log. Nessuna via dalle API trovata: provato inserendo la riga come proprietario del DB di prova | Isolare ogni oggetto in un sottopunto di salvataggio (`savepoint`): l'errore su un oggetto lo salta e lo segnala; avviso a chi gestisce la piattaforma quando un tenant fallisce il giro |
| **Rischi residui accettati** | Credenziali `agh_app` (una riassegnazione via SQL a un livello inferiore passa, ma la decisione è respinta con SoD-RED-2 e `decider_roles` è immutabile); trigger 0028 senza ricontrollo di `ai_systems.owner_id`; invio della comunicazione dichiarato; criteri della prova propria scritti dal responsabile; il tetto blocca per 30 giorni anche una riduzione legittima dopo un fatto nuovo, compresa quella chiesta dal CAIO, senza via d'uscita (resta la tutela più alta) | Custodia delle credenziali, registro esterno, eventuale via d'uscita del vertice con motivazione |
| **Debito tecnico** | L'avviso accorpato delle decadenze aggiorna solo il titolo: una volta letto, le decadenze successive non lo rendono di nuovo «non letto». Le evidenze: Security le revisiona per permesso del ruolo, mentre `DECISION_RULES.evidence_review` indica Compliance o CAIO (stesso livello minimo, quindi non è una discesa di livello). In un tenant senza vertice l'evento d'insistenza si scrive a ogni richiesta respinta (l'avviso no) | Riportare «non letto» all'avviso accorpato; allineare i ruoli delle evidenze; limitare anche l'evento |

**Che cosa resta prima dei dati veri:**
1. correggere T-208;
2. il penetration test esterno secondo `07`;
3. la custodia delle credenziali e un registro esterno non modificabile;
4. la revisione legale dei flussi di notifica e della decadenza;
5. una prova con un tenant piccolo vero.

### 0.1 Stato di ogni difetto

| Difetto | Stato | Prova |
|---|---|---|
| T-202 … T-205 | Chiusi (confermati) | `v24` |
| T-206 (Media) | **Chiuso** | `[T-206 riprova]`; p111, p112 |
| T-207 (Bassa) | **Chiuso** | `[T-207 riprova]`; p113 |
| T-208 (Bassa) | **Nuovo, aperto** | p114 (dato anomalo e giro quotidiano); non automatizzabile nella suite nera |

### 0.2 T-206 in più categorie (disattivazione dalla rotta dell'amministratore)

| Caso | Alla nascita | Dopo la disattivazione | Dopo la riattivazione |
|---|---|---|---|
| Gravità più bassa su SmartHub chiesta da Security (CAIO parte) | Roberto, ruoli `{caio}` | Nessuno ammesso: decade subito; Laura → 409 `TASK_CLOSED` | Resta decaduta |
| Gravità più bassa su Forecast chiesta dal CAIO | Roberto, ruoli `{board}` | Decade subito; Laura e Paolo non decidono | Resta decaduta |
| «Non è un incidente» su Forecast chiesto da Security | Laura, `{compliance,caio}` | Passa a Fabio (CAIO, livello pari o superiore) | Torna a Laura |
| Rinvio di un'azione (gestore Paolo) | Paolo, `{caio}` | Passa a Fabio; Laura → 403 | Torna a Paolo |
| Come `agh_app`: `assignee_id` → Laura su una decisione `{board}` | — | La riga passa; Laura decide → **403 SoD-RED-2**; Laura respinge (non riduce) → 200 | — |
| Come `agh_app`: `decider_roles` → `{compliance}` | — | Respinto dal trigger | — |

Pilotare la decisione verso una persona compiacente: un amministratore può disattivare qualcuno, ma la decisione va solo a chi la regola ammette allo stesso livello o più in alto. La disattivazione resta un atto tracciato (e segnalato come conflitto se l'amministratore è parte, T-193).

Non ho provato la catena su due persone dello stesso ruolo: il seed ha un solo CAIO e un solo vertice, e il CAIO è l'amministratore.

### 0.3 T-207: tetto, `NO_DECIDER`, aggiramenti

- **Nessun decisore:**
  - la prima proposta decade (202 `lapsed`); la seconda e la terza dello stesso oggetto → 409 `NO_DECIDER`;
  - l'altro regime (art. 34) è un oggetto diverso: una decadenza, poi `NO_DECIDER`;
  - 2 oggetti → 4 avvisi urgenti (2 destinatari ciascuno), non di più;
  - l'atto protettivo (invio dell'art. 33) → 200.
- **Proposta del CAIO responsabile dell'impiego, dopo `NO_DECIDER` di Laura:** 202 con decisore. Cambiato il proponente, Laura non è più parte e può decidere. È separazione normale (chi propone non decide), non un aggiramento.
- **Tetto sulla gravità:**
  - tre richieste con dimensioni diverse (1/1/1, 1/1/2, 1/2/1), alternando Paolo e Laura, tutte respinte;
  - la quarta, la quinta e quella del CAIO → 409 `REDUCTION_REPEAT_LIMIT`. Il conteggio è per oggetto, non per persona;
  - 4 richieste in più → 1 solo evento d'insistenza e 1 avviso al vertice (non urgente);
  - alzare la gravità dopo il tetto → 200.
- **Avviso accorpato:** «(N volte)» nel titolo; letto, non torna «non letto» (debito).

### 0.4 Giro quotidiano vero (dopo 0030)

- CAIO e vertice disattivati nel DB di prova, poi giro a +3 giorni:
  - la **rinuncia alla penale decade** (`penalty_waiver_status = lapsed`): il vincolo corretto dalla 0030 regge;
  - il **riesame al terzo rinvio decade**: l'azione torna «da fare» con la stessa scadenza e 2 rinvii;
  - giro con 51 effetti, nessun tenant fallito.
- Con un dato anomalo il giro del tenant fallisce per intero, e torna a funzionare solo dopo la rimozione della riga (T-208).

### 0.5 Chiusura della sessione del Wizard da parte di altri

| Prova | Esito |
|---|---|
| Senza motivazione / motivazione troppo corta | 400 |
| Con motivazione | 200; avviso a Marco («ha chiuso la tua sessione … senza invio: motivo») ed evento `wizard.session_closed` |
| Sessione già inviata | Non si chiude (404) |

Non si può usare per far sparire una classificazione in esame.

### 0.6 Numeri e modello finto

- **Suite nera completa** su seed pulito: **591 passati, 14 saltati (gli attesi), 0 falliti**, su 605 test in 40 file; 791 s; nessun «fetch failed». Log in `tests/.sec-env/full-run-r16.txt`. Coincide con i numeri dichiarati dallo sviluppatore.
- **Modello finto: nessuna chiamata al modello vero.**
  - Prima di ogni test, a ogni avvio, il contatore del finto è salito da 0 a 1 con la chiamata di prova.
  - Dopo la suite il finto aveva ricevuto 13 richieste, e il server non aveva connessioni verso l'esterno.
  - Il giro quotidiano lanciato a parte aveva la chiave finta e `ANTHROPIC_BASE_URL` sul finto.

### 0.7 Non provato

- La catena di disattivazioni tra due persone dello stesso livello (il seed ha un solo CAIO e un solo vertice).
- Le categorie Fornitori `penalty_waiver` e `plan_escalation` con la disattivazione dalla rotta (solo decadenza al giro quotidiano).
- `evidence_review` con la disattivazione.
- `afterRollback` fuori dalle richieste HTTP.
- MVP3 a mano.
- Tutto ciò che è elencato in `07` §5.

---

## 0.O Quindicesima riprova (contratti 0.9.6, audit-0.10.0, openapi 0.14.0)

Istanza 3100 su `agh_sec` con seed di base, della sorveglianza e delle verifiche. Nessuna migrazione nuova.
- **Modello finto prima di ogni test.** Partito sulla 3199 prima dell'istanza. Dopo `/__reset`, la chiamata di prova (racconto del Wizard) ha portato il contatore da 0 a 1; il server non aveva connessioni verso l'esterno. Verifica ripetuta a ogni riavvio.
  - Memoria libera tra 440 e 520 MB per tutto il giro: nessuna caduta e nessun «fetch failed».
- **Codice letto:**
  - `domain/lapse.ts`;
  - `domain/acts.ts` (`DECISION_CATEGORIES` con «che cosa vale nel frattempo», `NOT_DUTY_REVIEWED`);
  - `domain/assignments.ts` (`reassignDecisionTasks`, `decisionHandoffCheck`);
  - `policy.ts` (`DECISION_REASSIGN_ROLES`);
  - `actions/service.ts` (`postponeAction`, decadenze);
  - `incidents/obligation-service.ts` (`supersedeExclusion`, invio, decadenza);
  - `incidents/service.ts` (decadenze, scelta per la gravità);
  - `jobs/deadlines.ts`, `routes/wizard.ts`, `mvp3/people/service.ts` (`recordAssessment`).
- **Prove manuali** in `tests/.sec-env`: p105–p110, cancellate a fine giro.
- **Giro quotidiano delle scadenze eseguito davvero** sull'istanza di prova (`runDeadlineJob` con la data spostata di 3 giorni). Prima del giro il vertice è stato disattivato nel database di prova e riattivato subito dopo.

### 0.0 Giudizio d'insieme: ora è «solido»?

**No, non ancora: resta un difetto di gravità media, circoscritto.** T-204 e T-205 sono chiusi bene.
- La decadenza non produce mai l'esito meno prudente: in ogni categoria provata resta in vigore lo stato più protettivo.
- Gli atti protettivi restano possibili, ma solo a chi ha il ruolo per compierli.
- La proposta superata lascia un evento.

I difetti nuovi sono due:
- **T-206 (Media):** la riassegnazione dopo una disattivazione usa ruoli diversi da quelli della scelta iniziale (`DECISION_REASSIGN_ROLES`). Per la gravità più bassa chiesta dal CAIO, in modalità enterprise la scelta iniziale è il vertice (SoD-INC-2, «livello superiore»). Disattivato il vertice, la decisione passa a Compliance, un livello inferiore, che la autorizza (S1 → S4, 200). Riprodotto con la vera rotta dell'amministratore `/users/:id/disable`.
- **T-207 (Bassa):** una riduzione senza nessuno ammesso decade subito, ma si può riproporre all'infinito. Ogni proposta scrive un evento e manda un avviso **urgente** a tutti i CAIO e al vertice: 12 proposte hanno prodotto 12 eventi e 24 avvisi urgenti. È rumore che può nascondere un avviso vero. Lo può fare solo chi ha già il ruolo per proporre (Compliance o CAIO).

**Separazione richiesta.**

| Categoria | Che cosa | Che cosa serve |
|---|---|---|
| **Difetti** | T-206 (Media), T-207 (Bassa) | T-206: alla riassegnazione, ricalcolare i ruoli con la stessa funzione della scelta iniziale (dipende da chi ha chiesto e dalla modalità). Senza decisore la proposta decade. T-207: dopo una decadenza, attesa prima di riproporre la stessa riduzione sullo stesso oggetto, oppure un avviso solo per la prima decadenza |
| **Rischi residui** | Credenziali `agh_app`; trigger 0028 senza ricontrollo del cambio di `ai_systems.owner_id`; i criteri della prova propria del fornitore li scrive il responsabile dell'impiego (dichiarato); chi dichiara una comunicazione «inviata» ne attesta il fatto: il server non può verificare l'invio vero | Custodia delle credenziali; registro esterno non modificabile; controllo a campione degli invii (riferimento del protocollo) |
| **Debito tecnico** | `POST /wizard/sessions/:id/close` è etichettata «atto su di sé», ma la chiude anche il CAIO, Compliance o il responsabile dell'impiego (provato: il CAIO chiude la sessione di Marco, 200). La stessa riduzione si può ripetere in ciclo (riesame al terzo rinvio che decade e si richiede), senza spostare la scadenza | Correggere l'etichetta e il motivo in `NOT_DUTY_REVIEWED` |

**Il ciclo di riprove può fermarsi?** Sì, dopo la correzione di T-206 (e di T-207, che è breve) e una riprova mirata solo su quei due punti. Il resto della superficie ha retto per due giri di fila sugli stessi schemi. Altri giri interni rendono sempre meno: conviene passare al penetration test esterno. Prima dei dati veri:
1. penetration test esterno indipendente (§8, §9), compresi accesso vero (OIDC), sessioni, rete e configurazione;
2. custodia delle credenziali del database (`agh_app`) e registro degli eventi esterno e non modificabile;
3. revisione legale dei flussi di notifica (GDPR art. 33/34, NIS2, AI Act art. 73), compresa la decadenza «subito» delle esclusioni;
4. prova con un tenant piccolo vero (poche persone, più ruoli per persona, un solo membro del vertice): è lì che contano decadenze e riassegnazioni;
5. prova a mano dei 7 atti di MVP3 e della rinuncia alla penale fino alla decadenza dopo 48 ore.

### 0.1 Stato di ogni difetto

| Difetto | Stato | Prova |
|---|---|---|
| T-202 (Alta), T-203 (Media) | Chiusi (confermati) | `[T-202 riprova]` ×3, `[T-203 riprova]` |
| T-204 (Media) | **Chiuso** | `[T-204 riprova]`; p105 |
| T-205 (Media) | **Chiuso** | `[T-205 riprova]`; p105 |
| T-206 (Media) | **Nuovo, aperto** | `[DIFETTO T-206]`; p109 |
| T-207 (Bassa) | **Nuovo, aperto** | `[DIFETTO T-207]`; p105 |

### 0.2 T-204: varianti provate

| Variante | Esito |
|---|---|
| Gestore Paolo, responsabile dell'azione Chiara, impiego di Fabio | Rinvii 1–2 approvati da Paolo; riesame al vertice (Roberto); Fabio ritira → 403 |
| Gestore = responsabile dell'azione (Paolo) | Rinvii e riesame al vertice: Paolo è escluso; Fabio ritira → 403 |
| Gestore = responsabile dell'impiego (Fabio) | Non si arriva alle azioni: Fabio non può dichiarare contenuto (403 SoD-RED-1), e crea le azioni solo il gestore o il CAIO |
| Azione in riesame | Il responsabile dell'azione può ancora allegare prove e dichiararla eseguita (`attach_proof`, `declare_done`) |

### 0.3 La decadenza: categoria per categoria

| Categoria | Che cosa succede quando decade | Più prudente? |
|---|---|---|
| Esclusione di una comunicazione | Decade subito (202 `lapsed: true`); la comunicazione resta «dovuta» e il termine corre | Sì |
| Gravità più bassa | Revisione `lapsed`; resta la gravità più alta | Sì |
| «Non è un incidente» | Resta un incidente | Sì |
| Ratifica / conferma del contenimento | La misura resta; il contenimento resta non confermato | Sì |
| Rinvio di un'azione | Rinvio `lapsed`; resta la scadenza | Sì |
| Riesame al terzo rinvio | Provato al giro quotidiano a +3 giorni: l'azione torna «da fare» con la **stessa scadenza**, il contatore dei rinvii resta a 2 e una nuova richiesta riapre il riesame (409 con un nuovo `reviewTaskId`). Il ciclo non sposta mai la scadenza e l'azione risulta in ritardo anche in riesame (`overdue` vale anche per `under_review`) | Sì; il ciclo produce solo rumore (T-207) |
| Rinuncia alla penale | Rinuncia `lapsed`; la penale resta applicabile | Sì (letto nel codice; non provato fino alla decadenza) |
| Escalation del piano | Non decade: resta «manca chi può farlo» al CAIO e al vertice | Sì |

La decadenza scatta solo con un'attività **senza destinatario o con destinatario disattivato**. Non si può far decadere una decisione che ha un decisore attivo. Rendere «parti» tutti i possibili decisori porta sempre allo stato più protettivo.

### 0.4 Atti protettivi, riproposte, riassegnazione

- **Atti protettivi con un'esclusione in attesa** (decisore Roberto): Security su un regime GDPR, un altro responsabile d'impiego, l'auditor e il vertice ricevono `allowedActions: []` e 403 sia per l'invio sia per il ritorno a «dovuta». Procurement riceve 404. Il nuovo `allowedActions` non apre nulla a ruoli sbagliati.
- **Proposta superata:** l'atto protettivo compiuto da un ruolo ammesso annulla l'attività come «superata» e scrive `obligation.exclusion_superseded`, con l'attività e chi l'ha proposta nel «prima». La traccia resta.
- **Riproposta a raffica:** nessun limite (T-207).
- **Riassegnazione dei disattivati:**
  - giro quotidiano con il vertice disattivato: due gravità più basse chieste da Security passano a Laura (Compliance), che non è parte in causa;
  - la gravità più bassa chiesta dal CAIO passa anch'essa a Laura, che la autorizza (T-206);
  - le altre riduzioni senza decisore decadono: 4 riesami, 13 esclusioni;
  - alla riattivazione, `decisionHandoffCheck` ricontrolla le parti. `restoreFlaggedTasks` invece restituisce senza ricontrollo le attività rimaste intestate alla persona; l'atto è comunque ricontrollato alla decisione (`decideDecisionParty`).

### 0.5 Le rotte di `NOT_DUTY_REVIEWED`

| Rotta | Esito |
|---|---|
| `POST /people/person-roles/:id/assessments` | Niente autovalutazione; un responsabile d'impiego solo sui ruoli dei propri impieghi; indipendenza di chi conduce e di chi registra (`independenceViolation`); la conferma è separata. Regge (letto nel codice) |
| `own-test/criteria/freeze`, `own-test/results` | Congelare aumenta la tutela. Residuo dichiarato: i criteri li scrive il responsabile |
| `POST /decision-points/:id/recompute-approver` | Solo il CAIO, ricalcolo con le regole del presidio |
| `POST /wizard/sessions/:id/submit` | Solo l'autore (altri → 403) |
| `POST /wizard/sessions/:id/close` | Etichetta sbagliata (debito): la chiude anche il CAIO (200 sulla sessione di Marco). Chiudere una sessione non inviata non cambia la classificazione dell'impiego |

### 0.6 Numeri e modello finto

- `v24` da solo: 11 test, 9 passati, 2 falliti attesi (`[DIFETTO T-206]`, `[DIFETTO T-207]`).
- **Suite nera completa** su seed pulito: **589 passati, 14 saltati (gli attesi), 2 falliti** (`[DIFETTO T-206]` e `[DIFETTO T-207]`, attesi), su 605 test in 40 file, in 801 s. Log in `tests/.sec-env/full-run-r15.txt`. Le specifiche MVP3 sono passate. I numeri dichiarati dallo sviluppatore (589/14/0) coincidono, al netto dei due test nuovi.
- **Modello finto: nessuna chiamata al modello vero.**
  - Prima di ogni test e a ogni riavvio, il contatore del finto è salito da 0 a 1 con la chiamata di prova.
  - Dopo la suite completa il finto aveva ricevuto 8 richieste, e il server non aveva connessioni verso l'esterno.
  - Istanza sempre avviata con `sec-env.ps1` (chiave finta, `ANTHROPIC_BASE_URL=http://127.0.0.1:3199`). Anche il giro delle scadenze lanciato a parte aveva la chiave finta.
  - Solo `tsx` e `vitest` già in `node_modules`; `AGH_BASE_URL` con `/api/v1`.

### 0.7 Non provato

- La rinuncia alla penale fino alla decadenza dopo 48 ore: nessun percorso in cui il CAIO e il vertice siano tutti parti. È letta nel codice ed è coperta dal test generato dello sviluppatore.
- I 7 atti di MVP3 a mano (solo la suite).
- Un tenant piccolo vero e due CAIO nello stesso tenant.
- La riattivazione tramite la rotta con attività riassegnate e su cui il sostituto ha lavorato.
- Carico, OIDC vero, rete.

---

## 0.N Quattordicesima riprova (contratti 0.9.5, audit-0.9.0, openapi 0.13.0)

Istanza 3100 con le migrazioni fino a `0028_t202.sql`, seed di base, della sorveglianza e delle verifiche.
- **Modello finto dimostrato prima di ogni test.** Il modello finto è partito sulla 3199 prima dell'istanza, e l'istanza è stata avviata con `sec-env.ps1` (chiave finta, `ANTHROPIC_BASE_URL=http://127.0.0.1:3199`).
  - Dopo `/__reset`, una chiamata di prova (racconto del Wizard) ha fatto salire il contatore del finto da 0 a 1.
  - Il processo del server non aveva connessioni verso indirizzi non locali.
  - La verifica è stata ripetuta a ogni riavvio. I seed li ho lanciati con `backend/node_modules/tsx`, senza `npx tsx`.
- **Codice letto:**
  - `domain/policy.ts` (`pickDecider`, funzioni delle parti, `DECISION_RULES`, `decideDecisionParty`, `decideIncidentAct`, `decideEvidenceReview`, `decideVendorAct`, `decideMvp3Act`);
  - `domain/acts.ts`;
  - `workflow/engine.ts` e `workflow/definitions-incident.ts`;
  - `actions/service.ts`, `vendors/core.ts`, gli hook di `app.ts`;
  - migrazione 0028.
- **Prove manuali** in `tests/.sec-env` (p103, p104, cancellate a fine giro) e SQL come `agh_app` in transazioni annullate.

### 0.0 Giudizio d'insieme: ora è «solido»?

**No, non ancora, ma ci siamo vicini.** La regola delle parti (SoD-RED-1) è reale e regge su tutte le varianti di T-202 e T-203 che ho provato:
- chi chiede;
- chi decide quando non è l'assegnatario;
- il terzo;
- la rotta propria e il motore delle attività;
- la collusione incrociata tra due responsabili.

Gli aumenti della tutela restano liberi. Restano due difetti nuovi, di gravità media, entrambi in punti in cui le parti dichiarate sono troppo poche o la regola produce un blocco:

- **T-204 (Media):** il riesame del terzo rinvio di un'azione correttiva va al CAIO escludendo solo il responsabile dell'azione. Se il CAIO è responsabile dell'impiego, ritira lui l'azione correttiva del proprio incidente. È l'eccezione dichiarata «il responsabile dell'impiego non è parte per rinvio e riesame»: non regge.
- **T-205 (Media):** quando tutti sono parti, l'esclusione di una comunicazione dovuta resta senza assegnatario, e il messaggio è chiaro. Ma la proposta in sospeso blocca sia l'invio sia il ritorno a «dovuta», mentre il termine di legge corre.

**Separazione richiesta.**

| Categoria | Che cosa | Che cosa serve |
|---|---|---|
| **Difetti** (da correggere prima della rete) | T-204 (Media), T-205 (Media) | T-204: il responsabile dell'impiego e il gestore dell'incidente tra le parti di `action_review` (almeno per l'esito «ritira») e di `action_postponement`. T-205: invio sempre possibile; chi ha proposto l'esclusione può ritirarla |
| **Rischi residui accettabili da documentare** | Credenziali `agh_app`; trigger 0028 che non ricontrolla il cambio di `ai_systems.owner_id` (il server ricalcola all'atto); cambio del responsabile dell'impiego per «uscire» dalle parti (serve la dichiarazione verificata da un'altra persona) | Custodia delle credenziali, registro esterno non modificabile |
| **Debito tecnico** (controllo presente, nessun varco provato) | Tipo `duty`/`work` scritto a mano nel registro; chi approva il rinvio esclude solo il responsabile dell'azione; il responsabile dell'impiego registra i risultati dei test propri del fornitore; le attività di decisione di un utente disattivato sono solo segnalate, non riassegnate | Una regola nella scansione che verifichi le etichette `work` (per esempio: nessuna rotta `work` scrive tabelle di dovere); riassegnazione guidata |

**Che cosa manca per dire «solido»:** correggere T-204 e T-205 e fare una riprova breve. Poi, prima dei dati veri:
1. penetration test esterno indipendente (§8, §9), compreso l'accesso vero (OIDC), la sessione e la configurazione di rete;
2. custodia delle credenziali `agh_app` e del database (gestore dei segreti, rotazione) e registro degli eventi esterno e non modificabile;
3. revisione legale dei termini e dei flussi di notifica (GDPR art. 33/34, NIS2, AI Act art. 73);
4. prova con un tenant piccolo vero (poche persone, più ruoli per persona), dove i vicoli ciechi si vedono davvero;
5. prova a mano dei 7 atti di MVP3 e di una delega o sostituzione di persona, che oggi non ha una rotta.

### 0.1 Stato di ogni difetto

| Difetto | Stato | Prova |
|---|---|---|
| T-201 (Media) | Chiuso (confermato) | `[T-201 riprova]` in `v23` |
| T-202 (Alta) | **Chiuso** | `[T-202 riprova]` ×3 in `v24`; p103 |
| T-203 (Media) | **Chiuso** | `[T-203 riprova]` in `v24`; p103 |
| T-204 (Media) | **Nuovo, aperto** | `[DIFETTO T-204]` in `v24` |
| T-205 (Media) | **Nuovo, aperto** | `[DIFETTO T-205]` in `v24` |

### 0.2 T-202 e T-203: varianti provate

| Variante | Esito |
|---|---|
| Gravità più bassa su SmartHub (Fabio, CAIO e responsabile) chiesta da Paolo | Assegnata a Roberto (vertice); Fabio, che non è l'assegnatario, decide → 403 |
| Revoca della propria sospensione con rischio accettato (`lifted`) | 403 SoD-RED-1 |
| Conferma della misura urgente disposta da Paolo | 403 |
| «Contenuto» dichiarato da Fabio | 403 |
| «Rendi permanente» | 409 `RCA_NOT_VALIDATED` (blocco di stato; aumento della tutela) |
| Ratifica della misura urgente | Assegnata a Roberto |
| Esclusione GDPR incrociata: Laura su SmartHub, Fabio su Supporto Clienti | Entrambe a Roberto: la collusione incrociata non riesce |
| Motore delle attività come via alternativa | 409 |
| Gravità più alta, C4 disposta dal responsabile (aumenti) | 200 / 201 |
| Evidenza di SmartHub caricata da Paolo: Fabio approva / respinge | 403 / 200; revisione assegnata a Laura |

### 0.3 Difetti nuovi

**T-204 (Media) — Il responsabile dell'impiego ritira l'azione correttiva del proprio incidente.** Passi (`[DIFETTO T-204]`):
1. Incidente su SmartHub (responsabile Fabio, CAIO), gestore Paolo, analisi delle cause validata.
2. Paolo crea un'azione correttiva con Chiara come responsabile.
3. Chiara chiede tre rinvii. I primi due li approva Paolo (gestore).
4. Al terzo rinvio si crea il riesame (`action_review`), assegnato a **Fabio**: `pickOther(['caio'], {ownerId: Chiara})`.
5. Fabio decide `{action:'approve', outcome:'withdraw'}` → **200**. L'azione passa a `withdrawn` (AZ-2026-0008 e AZ-2026-0010 nelle prove).

Ritirare un'azione correttiva riduce la tutela quanto abbassare la gravità. Le parti di `action_review` (solo il responsabile dell'azione e chi chiede) sono troppo poche.

**T-205 (Media) — Vicolo cieco su una comunicazione dovuta.** Passi (`[DIFETTO T-205]`):
1. Roberto (vertice) segnala un incidente su SmartHub (Fabio, CAIO), con violazione di dati personali ad alto rischio.
2. Laura (Compliance) propone «non dovuta» per GDPR art. 33 → 202.
3. Le parti sono vertice, CAIO e Compliance, cioè tutti i possibili decisori. L'attività resta senza assegnatario, con il fatto «Manca chi può farlo», chiaro.
4. L'invio della comunicazione → 409 `OBLIGATION_STATE_CHANGED`.
5. Il ritorno a «dovuta» (PATCH) → 409.

Nessuno può agire e il termine di 72 ore corre (INC-2026-007 e INC-2026-008 nelle prove). Il blocco è sicuro rispetto alla riduzione, ma impedisce l'adempimento. Rimedio: l'invio e il ritorno a «dovuta» aumentano la tutela e devono restare sempre possibili. In alternativa, chi ha proposto ritira la proposta.

### 0.4 Eccezioni dichiarate: giudizio

| Eccezione | Giudizio |
|---|---|
| Il gestore dell'incidente non è parte per revoca e contenimento | Accettabile: è un ruolo operativo nominato da altri; le riduzioni restano sotto SoD-RED-1 per il responsabile dell'impiego e chi segnala |
| Il responsabile dell'impiego non è parte per rinvio e riesame | **Non regge per il riesame** (T-204). Per l'approvazione del rinvio è debito: l'approva il gestore o, in mancanza, il CAIO, che può essere il responsabile dell'impiego |
| Le proroghe dei piani di rimedio restano a Procurement | Accettabile: riguardano un fornitore, non un impiego proprio; la rinuncia alla penale e l'escalation sono sotto la regola delle parti |
| `verifiabilityLevel` resta a chi dispone la verifica | Accettabile, debito basso |
| 18 categorie senza la regola delle parti | Ne ho controllate a campione le ragioni: plausibili. L'unica debole è proprio `action_review` (T-204), che ha la regola ma con parti troppo poche |
| 116 atti non `duty` (61 `work`) | Nessuna rotta GET che scrive stato di dovere, nessun hook che compie atti. Resta il rischio delle etichette scritte a mano (debito) |

### 0.5 Altri punti di attacco

- **Trigger 0028 come `agh_app`** (transazioni annullate):
  - verificatore e poi responsabile dell'azione, in due istruzioni o in una → respinto (SoD-VER-1);
  - verificatore e poi cambio di `ai_systems.owner_id` → passa (residuo dichiarato);
  - azione già verificata: il cambio del responsabile non riscrive la storia.
- **Scansione:** le occorrenze sospette erano falsi positivi (la rotta successiva nel file). Aggirarla richiede un'etichetta `work` sbagliata: la scansione non la vede.
- **`protection_reduction` in `/audit/board-decisions`:** presente come categoria («Decisione che riduce la tutela»), letta da Elena (auditor) → 200. Non ho controllato che ogni singola decisione del vertice vi sia conteggiata.
- **MVP3:** `decideMvp3Act` letto (7 atti); prova affidata alle specifiche MVP3 della suite nera (passate).

### 0.6 Numeri della quattordicesima riprova e modello finto

- `v24` da solo: 9 test, 7 passati, 2 falliti attesi (`[DIFETTO T-204]`, `[DIFETTO T-205]`).
- **Suite nera completa** su seed pulito: **587 passati, 14 saltati (gli attesi), 2 falliti** (`[DIFETTO T-204]` e `[DIFETTO T-205]`, attesi), su 603 test in 40 file, in 709 s. Log in `tests/.sec-env/full-run-r14.txt`. Le specifiche MVP3 sono passate.
- Un primo lancio della suite con l'indirizzo base senza `/api/v1` (errore mio) ha dato 404 ovunque. L'ho scartato e, dopo un nuovo seed, ho ripetuto.
- **Modello finto: nessuna chiamata al modello vero.**
  - A ogni avvio dell'istanza il contatore del finto è salito da 0 a 1 con la chiamata di prova.
  - Il server non ha mai avuto connessioni verso indirizzi non locali, né prima né dopo la suite.
  - L'istanza è sempre stata avviata con `sec-env.ps1`, che impone la chiave finta e `ANTHROPIC_BASE_URL=http://127.0.0.1:3199`.
  - Non ho usato `npx` per scaricare pacchetti: solo `tsx` e `vitest` già in `node_modules`.

### 0.7 Non provato

- I 7 atti di MVP3 a mano (solo la suite).
- Il tenant Beta piccolo con più ruoli per persona: solo il caso «tutti parti» su Alfa.
- Delega o sostituzione (non c'è una rotta di riassegnazione).
- Due CAIO nello stesso tenant.
- Il cambio del responsabile dell'impiego a decisione in corso.
- Carico, accesso OIDC vero, rete.

---

## 0.M Tredicesima riprova (audit-0.8.0, sorv-0.3.4, openapi 0.12.0)

Istanza 3100 con le migrazioni fino a `0027_t201.sql`, seed di base, della sorveglianza e delle verifiche.
- Lettura del codice: `domain/policy.ts` (`decideVerification`, `partiesInCause`, `verificationPool`, `decideTaskAct`), `domain/acts.ts` (registro degli atti), `test/acts.test.ts` e la scansione `test/person-fields-scan.ts`, `actions/service.ts`, `incidents/service.ts`, `incidents/obligation-service.ts`, `routes/evidence.ts`, `routes/proposals.ts`, `vendors/core.ts`, `vendors/disputes.ts`, `wizard/service.ts` (`returnToAuthor`), migrazione 0027.
- Prove manuali in `tests/.sec-env` (p99, p100, p101, cancellate a fine giro) e SQL come `agh_app` in transazioni annullate (scratchpad).
- Nuovo file di test `tests/specs/v24-acts.test.ts`; `v23` aggiornato (T-199 e T-201 indipendenti dall'ordine).
- Infine `v22` + `v23` + `v24` e la suite nera completa con il modello finto.

### 0.0 Giudizio d'insieme: ora è «solido»?

**No, non ancora.** T-201 è chiuso bene: la regola di chi verifica è una sola, vale in nomina e in esecuzione, si ricalcola al momento dell'atto e il motore delle attività non è una via alternativa. Il registro degli atti è il passo giusto. **Ma dei 28 atti dichiarati scoperti, 5 sono varchi veri** (tutti sullo stesso schema) e formano due difetti nuovi:

- **T-202 (Alta), incidenti:** le decisioni che **riducono la tutela** su un incidente le prende il responsabile dell'impiego coinvolto, quando è anche CAIO o Compliance. Il server sceglie «un'altra persona» escludendo solo chi chiede, non le parti in causa. È proprio il caso che SoD-INC-1 vieta già per la classificazione e per «non è un incidente» (dove il controllo c'è e regge). Provato:
  - gravità più bassa di SmartHub (Fabio) da S1 a S4, autorizzata da Fabio;
  - comunicazione GDPR art. 33 di SmartHub dichiarata «non dovuta», approvata da Fabio;
  - la stessa esclusione su Supporto Clienti, approvata da Laura (Compliance e responsabile);
  - sospensione (C4) di SmartHub revocata da Fabio da solo, prima dell'analisi delle cause («accetto il rischio»): l'impiego torna attivo;
  - ratifica della misura urgente su SmartHub assegnata a Fabio (rifiuto non provato).
- **T-203 (Media), evidenze:** un'evidenza dell'impiego caricata da un'altra persona la approva il responsabile di quell'impiego (Fabio su SmartHub → 200). L'esclusione è solo «chi ha caricato».

**Separazione richiesta.**

| Categoria | Che cosa | Che cosa serve |
|---|---|---|
| **Difetti** (da correggere prima della rete) | T-202 (Alta), T-203 (Media) | Portare i 5 atti nel punto unico, con una funzione unica «parti in causa di un incidente / di un impiego» usata anche per scegliere l'assegnatario |
| **Rischi residui accettabili da documentare** | Credenziali `agh_app` (`app.user_id`, `app.auto_assign`, compiti falsi); trigger 0027 che non ricontrolla la riga se cambia dopo il responsabile dell'azione o dell'impiego (vale solo con `agh_app`; il server ricalcola all'atto); cambio di responsabile dell'impiego per «uscire» dalle parti (serve la dichiarazione verificata da un'altra persona) | Custodia delle credenziali e registro esterno non modificabile (già indicati) |
| **Debito tecnico** (controllo presente ma sparso, non un varco provato) | 23 dei 28 atti; la scansione degli atti si basa su un tipo (`duty`/`work`) scritto a mano | Portarli nel punto unico, nell'ordine di §0.3 |

**Che cosa manca per dire «solido».** Correggere T-202 e T-203 e aggiungere al registro una regola che la scansione possa verificare: per ogni atto `duty` che crea un'attività per «un'altra persona», l'assegnatario si sceglie con la funzione delle parti in causa, non con `pickExcluding(…, {chi chiede})`. Poi i 7 atti di MVP3, che questo giro non ha provato.

### 0.1 Stato di ogni difetto

| Difetto | Stato | Prova |
|---|---|---|
| T-199 (Alta) | Chiuso (confermato) | `[T-199 riprova]` |
| T-200 (Bassa) | Chiuso (confermato) | `[T-200 riprova]` |
| **T-201 (Media)** | **Chiuso** | `[T-201 riprova]`: l'auditor nomina la verificata → 403, con `declare-done` → 403; Laura verifica → 403 SoD-VER-1; Paolo (Security) non nominato → 403 SoD-VER-2; il motore delle attività (`complete`/`decision` sull'attività di verifica) → 409 |
| **T-202 (Alta)** | **Nuovo, aperto** | `v24`: tre `[DIFETTO T-202]` |
| **T-203 (Media)** | **Nuovo, aperto** | `v24`: `[DIFETTO T-203]` |

**Il 15° saltato dichiarato dallo sviluppatore.** Vero. `vitest.config.ts` ha `sequence.shuffle: true`. T-199 e T-201 usano la stessa verifica anticipata, e ce n'è una sola aperta per punto. Con la correzione, se T-201 gira per primo, l'azione resta «dichiarata eseguita» (la chiude solo Fabio), e T-199 non trova un'azione aperta e si salta. Ora entrambi usano `openEarlyVerification`: se l'azione è rimasta dichiarata eseguita, la riapre chi governa («non eseguita» con una nuova scadenza). T-201 la riapre comunque alla fine (`finally`).

### 0.2 `decideVerification`: attacchi provati

- **Cambio del responsabile dell'impiego per uscire dalle parti in causa.** Laura (responsabile) cede Supporto Clienti, e lo fa anche Fabio: la risposta è 200, ma nasce una dichiarazione da verificare e il responsabile non cambia. Serve una seconda persona. Rischio residuo (accordo tra due persone), non difetto.
- **Il nominato diventa parte in causa dopo la nomina.** `verificationPool` ricalcola all'atto: il nominato non è più ammesso e verifica chi governa (lettura del codice; SoD-VER-3).
- **Prove caricate da un terzo compiacente.** Caricano le prove solo il responsabile dell'azione o il CAIO, e chi carica diventa parte in causa. Niente da fare.
- **Due CAIO; vertice parte in causa.** Non provati: nel seed c'è un solo CAIO. Dal codice: `governing` filtra i CAIO ammessi, poi il vertice; se nessuno è ammesso, l'attività dichiara «manca chi può farlo», senza vicolo cieco.
- **Motore delle attività.** `POST /tasks/:id/complete` e `/decision` sull'attività `action_verification` → 409, l'azione resta «dichiarata eseguita» e l'attività resta aperta (`[controllo]` in `v24`).
- **Trigger 0027 come `agh_app`, in transazioni annullate.**
  - Rifiutati: verificatore = responsabile dell'impiego o dell'azione; `verified_by` = responsabile dell'azione; verificatore = revisore del punto (SoD-VER-2); verificatore = chi ha fornito i dati (SoD-VER-2); rilievo con verificatore = responsabile.
  - Passano, come dichiarato: Security come verificatore; chiusura diretta con `verified_by` Security (SoD-VER-2 resta nel server).
  - Passano per ordine delle scritture: prima il verificatore Fabio, poi Fabio responsabile dell'azione del rilievo; prima il verificatore Paolo, poi Paolo responsabile dell'impiego. Il trigger guarda solo il verificatore che cambia. Vale solo con le credenziali `agh_app`: rischio residuo.

### 0.3 I 28 atti scoperti: quanti sono varchi veri

**5 varchi veri su 28** (T-202: 4 rotte; T-203: 1 rotta). Ne ho provati 21 (non MVP3). I 7 atti di MVP3 non sono stati provati.

| Atto | Esito | Classificazione |
|---|---|---|
| `POST /incidents/:id/severity-revisions` | Autorizzazione al responsabile dell'impiego (CAIO), S1 → S4 | **Varco (T-202)** |
| `PATCH /notification-obligations/:id` («non dovuta») | Approvazione al responsabile dell'impiego (CAIO o Compliance) | **Varco (T-202)** |
| `POST /incidents/:id/containments/:cid/lift` | Il CAIO responsabile revoca da solo la sospensione del proprio impiego prima dell'analisi | **Varco (T-202)** |
| `POST /incidents/:id/containments` (misura urgente) | La ratifica va al CAIO responsabile, che può respingere o restringere | **Varco (T-202)**, rifiuto non provato |
| `POST /evidence/:id/review` | Il responsabile dell'impiego approva l'evidenza caricata da altri | **Varco (T-203)** |
| `POST /incidents/:id/triage` | SoD-INC-1 (il responsabile non classifica) | Sparso, regge |
| `POST /incidents/:id/not-an-incident` | Il responsabile non propone né riceve la conferma (provato) | Sparso, regge |
| `…/containments/:cid/confirm` | Seconda persona ≠ chi ha disposto; confermare protegge | Sparso, regge |
| `POST /incidents/:id/contained` | Gestore, Security o CAIO, con il livello minimo come gate | Sparso; con il CAIO responsabile è una riduzione minore → nel rimedio di T-202 |
| `POST /incidents/:id/closure-overdue` | Spiegazione del ritardo (gestore o CAIO) | Sparso, basso rischio |
| `POST /notification-obligations/:id/submit` | Invio: non riduce la tutela | Sparso, regge |
| `PUT …/criteria/:key/outcome`, `POST …/report` | Permessi calcolati del mondo (squadra indipendente, chi conduce) | Sparso, regge (coperto da `v23`) |
| `POST /proposals/:id/resolve` | Solo stato della proposta del Navigator, nessun effetto sugli obblighi | Debito, basso rischio |
| `PATCH /vendor-assessments/:id` | Istruisce Procurement, CAIO o Security; la decisione va al vertice se il CAIO è responsabile (provato sul seed: Roberto) | Debito: il CAIO responsabile può alzare le dimensioni con motivazione (non provato) |
| `…/opinions` (verifica e rinnovo) | Ruoli previsti; il responsabile dell'impiego dà il parere sul rinnovo per regola | Regge per scelta di progetto |
| `POST /vendor-events/:id/promote` | Aumenta la tutela | Regge |
| `POST /vendor-disputes/:id/penalty` | La rinuncia va al CAIO, escludendo il referente e chi chiede | Sparso, regge |
| `POST /remediation-plans/:id/extensions` | Procurement (spesso il referente) concede proroghe, limitate, con escalation | Debito, basso rischio |
| `POST /wizard/sessions/:id/return` | `assertReviewer`; rimandare non riduce | Sparso, regge |
| 7 atti MVP3 | Non provati in questo giro | — |

**Ordine di priorità per il debito** (dopo T-202 e T-203):
1. le altre riduzioni sugli incidenti (`contained`, rifiuto della ratifica) con la stessa funzione delle parti in causa;
2. `PATCH /vendor-assessments/:id` (giudizio sulle dimensioni dal CAIO responsabile dell'impiego);
3. i 7 atti di MVP3 (firma e sospensione delle raccolte, collegamento persona-utente, riesame delle qualifiche: dati dei lavoratori);
4. proroghe dei piani di rientro;
5. `proposals/:id/resolve`, `closure-overdue`, criteri e rapporto delle verifiche (già corretti, da spostare per uniformità).

### 0.4 Il test di scansione degli atti è aggirabile?

Oggi non ho trovato rotte che sfuggono alla scansione. Non ci sono `app.route({…})`, ricevitori con un altro nome o metodi registrati in altro modo. Ma è una scansione sintattica:
- salta i file che non contengono il testo `app.post(` / `patch` / `put` / `delete`;
- non riconosce un percorso passato in una variabile;
- ignora i GET (oggi i GET scrivono solo eventi di consultazione, non atti);
- **il tipo dell'atto (`duty`, `work`, `create`…) è scritto a mano**: un atto per conto di un dovere etichettato `work` esce dall'elenco degli scoperti senza che il test se ne accorga;
- il controllo «il file chiama la funzione» non prova che la chiami **quella** rotta.

Rimedio proporzionato: per i `duty`, un test che parta dalle categorie di attività di decisione (`registerStandaloneHandler`) e dalle funzioni che scelgono un assegnatario (`pickExcluding`, `pickOther`) e richieda una voce del registro collegata. È la porta di T-202.

### 0.5 Numeri della tredicesima riprova

- `v22` + `v23` + `v24`: 64 test. `v22` + `v23` tutti passati (58), compresi `[T-199 riprova]`, `[T-201 riprova]` e `[T-173 riprova]`. `v24`: 4 falliti attesi (`[DIFETTO T-202]` ×3, `[DIFETTO T-203]`), 2 `[controllo]` passati.
- Suite nera completa: 582 passati, 14 saltati (gli attesi), 4 falliti (`[DIFETTO T-202]` ×3 e `[DIFETTO T-203]`, attesi), su 600 in 40 file; 654 s; log in `tests/.sec-env/full-run-r13.txt` (esecuzione con il modello finto, su seed pulito).
- Interni dello sviluppatore (697/697, MVP3 79/79): non ripetuti da me; per sua dichiarazione i gruppi «base e sicurezza» e «wizard» non sono stati ripetuti dopo l'ultima modifica a `actions/service.ts`.

### 0.6 Non provato

- I 7 atti di MVP3.
- Due CAIO; vertice parte in causa; `assigneeMissing` reale sulla verifica anticipata.
- Il rifiuto della ratifica di una misura urgente da parte del CAIO responsabile.
- Il gestore dell'incidente coincidente con il responsabile dell'impiego (il triage lo consente; il contratto ammette i responsabili di sistema come gestori).
- La modalità non enterprise (la gravità più bassa chiesta dal CAIO va a Compliance, che potrebbe essere responsabile).
- Le prove tra tenant diversi sui nuovi trigger.
- Il frontend.

**Note di processo (errori del verificatore, da sapere).**
- **Chiamate al modello reale.** Per buona parte di questo giro ho avviato l'istanza 3100 senza `ANTHROPIC_BASE_URL` e la chiave finta (`tests/README.md`). Il backend carica `backend/.env` con `dotenv` (`src/config.ts`) e quindi ha usato **la chiave vera e il modello reale**: il modello finto riceveva 0 richieste.
  - Esecuzioni coinvolte: due suite complete, due esecuzioni dei file del Wizard e una prova (p102).
  - Ogni turno risultava «ok» ma durava 3–8 s, e questo ha fatto fallire per tempo scaduto 7–9 test del Wizard.
  - Spesa: l'ultima istanza con il modello reale ha registrato 70 turni per circa 1,67 USD. Le due suite complete precedenti non sono più ricostruibili, perché il registro del server viene riscritto a ogni avvio: stima prudente da qualche USD a una decina, entro i tetti dell'assistente (50 USD al giorno per tenant).
  - Al fornitore sono arrivati solo racconti sintetici di prova (nomi inventati, marcatori di test).
  - Io non ho aperto `backend/.env`: l'ha letto il processo del server.
  - Dopo la scoperta ho fermato l'istanza, l'ho riavviata con il modello finto (2 richieste ricevute dal finto in 114 ms), rifatto il seed e ripetuto la suite completa: i numeri in §0.5 sono di questa ultima esecuzione.
  - **Consiglio:** `sec-env.ps1 start` dovrebbe impostare da solo `ANTHROPIC_BASE_URL` e una chiave finta, oppure `DOTENV_CONFIG_PATH` verso un file vuoto, così che l'istanza di prova non possa mai leggere la chiave vera. Lo script è in `tests/`, ma non l'ho cambiato senza un accordo.
- Una volta ho lanciato `npx tsx` dalla cartella `tests`, e npx ha scaricato `tsx` nella propria cache utente (non nel progetto). Le prove successive usano il `tsx` già presente in `backend/node_modules`.

---

## 0.L Dodicesima riprova (audit-0.7.0, sorv-0.3.3, auth-0.1.8)

Istanza 3100 con le migrazioni fino a `0026_t199_t200.sql`, seed di base, della sorveglianza e delle verifiche.
- Lettura del codice: migrazione 0026, `domain/audit-work.ts`, `policy.ts` (`audit_work.edit`), deduzione in `assurance/model.ts` (`isAuditWorkOf`), `actions/service.ts`.
- Prove manuali nello scratchpad (p96, p97) e in `tests/.sec-env` (p98, cancellata a fine giro).
- Prove SQL come `agh_app` in transazioni annullate.
- Infine `v22` + `v23` e la suite nera completa con il modello finto.

### 0.0 Giudizio d'insieme: i cinque punti che mancavano

| Punto mancante (§0.K) | Stato | Prova |
|---|---|---|
| 1. Classificazione immutabile e tipizzata del dovere | **Fatto** | `duty_kind` nel corpo → 400; via SQL, UPDATE di `duty_kind`, `origin_id` e `system_id` rifiutati; categoria e oggetto delle attività immutabili; nessuna regola legge più il titolo |
| 2. Deduzione coerente con l'assegnazione | **Fatto** | `duty_assignments` scritta solo dal trigger (`agh_app`: INSERT e DELETE negati); la deduzione la legge; se manca la riga, l'atto conta come coinvolgimento (fallisce chiusa) |
| 3. Test di invarianza | **Fatto** (dichiarato: 19 test interni, non eseguiti da me) | Le prove nere della famiglia (`[T-192/196/198/199/200 riprova]`) passano |
| 4. Rete del database completa | **Fatto in parte** | SoD-AUD-7 nel database (con l'eccezione `app.auto_assign`); `task_handoffs` in sola aggiunta; inviti legati a `app.user_id`. La versione del punto si fa ancora avanzare con le credenziali `agh_app` (§0.5) |
| 5. Restituzione per singola attività | **Fatto** | Scenario di Marco: 55 attività su 56 tornano (resta solo quella a cui il sostituto ha risposto) |

**Il rimedio ora è strutturale e regge su tutto ciò che avevo indicato.** Resta però **un difetto nuovo della stessa famiglia**: T-201. La regola SoD-AUD-10 protegge il lavoro dell'auditor dalla **modifica**, ma non dalla **decisione**. Chi verifica l'esito di un'azione è scelto con regole per ruolo (Compliance, Security e CAIO verificano qualunque azione), e le persone escluse sono solo il responsabile dell'azione e chi gestisce l'origine, mai la parte verificata dell'impiego. Così la responsabile di Supporto Clienti, che è Compliance, verifica e chiude come «efficace» la verifica anticipata che l'auditor ha condotto sul suo impiego, senza nessuna nomina.

**È solido?** Quasi. Mancano due cose:
1. **SoD-AUD-10 su tutte le decisioni sul lavoro di verifica, non solo sulle modifiche:** verifica dell'esito, approvazione dei rinvii, riesame. Per un'azione `early_verification`, chi verifica deve essere scelto dal punto unico, con le stesse persone di `governing` (mai la parte verificata). In generale `excludedFromVerification` va spostata nel punto unico e deve includere la parte verificata dell'impiego.
2. Un **test generato** che per ogni `duty_kind` provi ogni decisione (verifica, rinvio, riesame, ritiro) da ciascun ruolo della parte verificata.

Corretto T-201, giudicherei il disegno **solido rispetto alla famiglia «il verificato decide su chi lo verifica»**. Restano allora solo i rischi residui documentati qui sotto, che considero accettabili.

**Difetti e rischi residui, separati.**
- **Difetti:** T-201 (Media).
- **Rischi residui accettabili, da documentare:**
  - Chi ha le credenziali del database `agh_app` può:
    - spacciarsi per un'altra persona (`app.user_id`);
    - marcare un'assegnazione come automatica (`app.auto_assign`), saltando la regola della squadra;
    - far avanzare la versione di un punto: un'attività di approvazione finta, inserita con `created_at` nel passato, supera `record_point_approval` (provato, versione 1 → 2).

    Il database non autentica la persona, e un ruolo separato per le funzioni non cambierebbe nulla: l'applicazione le chiamerebbe comunque con l'identità che dichiara. Il rimedio proporzionato è un altro:
    - credenziali `agh_app` custodite come segreto di produzione (rotazione, rete ristretta, niente accesso umano);
    - registro degli eventi copiato fuori dal database in forma non modificabile (WORM o catena di hash), così che una manomissione si veda anche quando non si può impedire.
  - La conversione dei dati della 0026 legge il titolo una sola volta: un'azione rinominata prima della migrazione resta classificata secondo il vecchio titolo. È un rischio una tantum, irrilevante in un'installazione nuova.

**Per il proprietario.**
- Chiusi T-199 e T-200, e i residui del database tranne quello sulla versione (con le credenziali `agh_app`).
- Resta **T-201 (Media)**.
- **Rete con dati veri:** dopo T-201 e il penetration test esterno. **Demo con dati finti: sì.**

### 0.1 Stato di ogni difetto

| Difetto | Stato | Dove |
|---|---|---|
| T-154 … T-198 | Chiusi (T-166 con riserva; T-197 completato con T-200) | §0.K e precedenti |
| T-199 natura della verifica anticipata dal titolo | **Chiuso** | §0.2 |
| T-200 restituzione per oggetto | **Chiuso** | §0.2 |
| Residui del database (versione, `task_handoffs`, invito per conto d'altri, SoD-AUD-7) | **Chiusi**, salvo chi ha le credenziali `agh_app` | §0.2, §0.5 |
| **T-201** il verificato verifica e chiude la verifica anticipata dell'auditor | **Aperto (Media)** | §0.3 |

### 0.2 Riprova, difetto per difetto

**T-199: chiuso.**
- Laura, la verificata, non cambia titolo né verificatore della verifica anticipata: 403 SoD-AUD-10, con i decisori indicati.
- `dutyKind` nel corpo, in creazione e in modifica → 400.
- Non accettano un nuovo responsabile: Elena che passa la verifica a Laura → 400; Fabio che la passa a Paolo → 400.
- Allarmi ripetuti su 4 mesi: resta 1 sola verifica anticipata aperta per punto.
- Rinvio chiesto da Laura → 403.
- Via SQL come `agh_app`:
  - UPDATE di `duty_kind`, `origin_id`, `system_id` → rifiutati;
  - INSERT di un'azione con il titolo «Verifica anticipata» ma `duty_kind = operational` e responsabile auditor → SoD-AUD-6;
  - categoria e oggetto delle attività → rifiutati;
  - `duty_assignments` → INSERT e DELETE negati.
- `[T-199 riprova]` passa.

**T-200: chiuso.**
- Scenario di Marco: 56 attività; 54 passano a Fabio; Fabio risponde a una richiesta.
- Alla riattivazione Marco ne ha 55, senza doppioni: torna tutto tranne la richiesta a cui Fabio ha risposto. L'attività dell'azione viene ricreata (nuovo id, stessa categoria).
- Laura disattivata e riattivata: 4 su 4.
- `[T-200 riprova]` passa.

**Residui del database.**
- La versione del punto avanza solo con una riga di approvazione: un'attività finta più gli UPDATE → rifiutati; `record_point_approval` con un'attività creata nella stessa transazione → rifiutata. Con `created_at` nel passato invece passa (§0.5).
- `task_handoffs`: riscrittura e DELETE → rifiutati.
- Rifiuto dell'invito senza `app.user_id` → rifiutato; con `app.user_id` dell'invitato passa (§0.5).
- SoD-AUD-7: un membro della squadra come responsabile dell'impiego → rifiutato; con `app.auto_assign='on'` passa (§0.5).

**Regressioni.**
- `v22` + `v23` sul codice nuovo: 57/57 prima delle prove aggiunte.
- `[T-173 riprova]` fallisce solo se la suite parte nella stessa shell dello script di reset: lo script esporta `AUTH_IP_MAX_FAILURES=100000`, che in produzione è rifiutato. È un artefatto dell'ambiente, non del backend.

### 0.3 Difetti nuovi

**T-201 (Media) — Il verificato verifica e chiude la verifica anticipata dell'auditor sul proprio impiego.**
- **Dove:**
  - `actions/service.ts` `verifyAction`: chi verifica sono i ruoli `VERIFIER_ROLES` (CAIO, Compliance, Security) oppure il verificatore indicato; `excludedFromVerification` esclude solo il responsabile dell'azione e chi gestisce l'incidente o il fornitore d'origine;
  - SoD-AUD-10 (`audit_work.edit`) copre le modifiche, non la verifica;
  - in più, l'auditor può nominare verificatrice la parte verificata (`PATCH verifierId: Laura` → 200).
- **Passi provati** (p97):
  1. Laura importa dati in allarme su DP-012-01 → AZ-2026-0012 `early_verification`, responsabile Elena;
  2. Elena carica la prova e dichiara eseguita, con verificatore Fabio;
  3. Laura, responsabile di Supporto Clienti e di ruolo Compliance, non nominata: `POST /actions/:id/verify {outcome: 'effective'}` → 200;
  4. l'azione è `closed`, verificata da Laura Conti; la verifica anticipata del punto risulta chiusa.

  Con `not_done` o `recurrent` la verificata potrebbe anche rimandare indietro più volte il lavoro dell'auditor.
- **Correzione:**
  - per `duty_kind = early_verification` verifica solo chi governa (CAIO non parte verificata, altrimenti il vertice), scelto dal punto unico;
  - `excludedFromVerification` va nel punto unico e comprende la parte verificata;
  - la nomina del verificatore di una verifica anticipata passa da `decideAssignment` con la stessa regola.
- **Test:** `[DIFETTO T-201]` in `v23`.

### 0.4 Numeri della dodicesima riprova
- `v22` + `v23`: 57/57 sul codice nuovo prima delle prove aggiunte.
- Dopo l'aggiornamento, in una shell con l'ambiente dello script di reset: 55 passati, 2 falliti (`[DIFETTO T-201]` atteso; `[T-173 riprova]` per l'artefatto descritto in §0.2), 1 saltato (secondo fattore di Laura, 401, transitorio).
- Suite nera completa: 579 passati, 14 saltati (gli attesi), 1 fallito (`[DIFETTO T-201]`, atteso), su 594; 647 s; log in `tests/.sec-env/full-run-r12.txt`.

### 0.5 Rischi residui e non provato
- **Rischi residui accettabili da documentare** (servono le credenziali `agh_app`, provati in transazioni annullate):
  - attività di approvazione finta con `created_at` nel passato più `record_point_approval` → versione 1 → 2;
  - `app.user_id` falsificato → rifiuto dell'invito per conto dell'invitato;
  - `app.auto_assign='on'` → membro della squadra nominato responsabile dell'impiego.

  Rimedio proporzionato in §0.0.
- **Non provato:**
  - i 19 test interni di invarianza (`backend/` non è toccato e non li ho eseguiti);
  - persone e ruoli di MVP 3;
  - un secondo auditor come verificatore;
  - la catena delle attività della sorveglianza alla riattivazione;
  - la restituzione tra tenant;
  - la persona che al ritorno è in conflitto;
  - le azioni rinominate prima della migrazione 0026.

---

## 0.K Undicesima riprova (audit-0.6.0, sorv-0.3.2, auth-0.1.7): il rimedio strutturale

Istanza 3100 con le migrazioni fino a `0025_policy_t196_t198.sql`, seed di base, della sorveglianza e delle verifiche.
- Lettura del codice: `domain/policy.ts`, `domain/person-fields.ts`, `test/person-fields-scan.ts` e `domain/assignments.ts`.
- Prove manuali nello scratchpad (p90 … p92) e in `tests/.sec-env` (p93 … p95, cancellate a fine giro).
- Prove SQL come `agh_app` in transazioni annullate.
- Infine `v22` + `v23` e la suite nera completa con il modello finto.

### 0.0 Giudizio d'insieme: il rimedio è reale o di facciata?

**È reale dal lato delle assegnazioni.** Le prove lo confermano:
- un solo punto (`assignable` / `decideAssignment`) decide, e restituisce sempre regola e motivo;
- il registro dei campi persona è controllato da un test che scandisce schemi zod, parametri di rotta e catalogo del database. Non ho trovato campi persona fuori dalla scansione: corpi multipart, query e parametri sono coperti o sono solo filtri;
- la rete del database (`can_assign`) rifiuta l'auditor su tutte le colonne provate come `agh_app`;
- gli annullamenti e le rimozioni dalla squadra passano dalla stessa regola nell'applicazione e nel database (`audit_can_cancel`).

**Non è ancora solido.** La stessa famiglia di difetti torna per la quinta volta (T-183, T-189, T-192, T-196, ora **T-199**), da una porta che il rimedio non chiude: la regola si decide **al momento dell'assegnazione**, ma con un **attributo modificabile dopo** dalla parte verificata.
- Se un'azione sia «verifica anticipata», cioè lavoro dell'auditor, lo dice il **titolo**: `title.startsWith('Verifica anticipata')` in `policy.ts`, in `assurance/model.ts` e nel trigger `mvp2_can_assign_guard`.
- Il titolo lo cambia chi ha titolo sull'origine, cioè proprio il responsabile verificato.
- Assegnazione e deduzione leggono lo stesso campo in due momenti diversi. Quando l'auditor carica la prova, il campo dice un'altra cosa.

**Che cosa manca per poter dire «solido».**
1. **Classificazione immutabile e tipizzata del dovere.** Esempi: un `origin_type = 'early_verification'` (o una colonna `duty_kind`) fissato alla creazione, bloccato dal trigger, mai ricavato da testo libero. Nel registro, accanto ai campi persona, vanno elencati anche i **campi che cambiano la classificazione** di un dovere (titolo, origine, stato), con il divieto di modificarli dopo l'assegnazione.
2. **Coerenza tra assegnazione e deduzione.** Un atto compiuto su un oggetto assegnato come «lavoro di verifica» non può mai diventare fonte di coinvolgimento. Il dovere va registrato al momento dell'assegnazione (`task_handoffs` va nella direzione giusta) e la deduzione deve leggere quello, non lo stato attuale.
3. **Test di invarianza.** La suite generata dal registro deve provare anche la sequenza assegna → modifica l'oggetto → l'assegnatario agisce, per ogni campo che classifica il dovere.
4. **Rete del database completa:**
   - anche la regola della squadra (SoD-AUD-7), oggi solo nell'applicazione;
   - la versione del punto decisionale, che si fa ancora avanzare inserendo un'attività di approvazione finta (§0.5).
5. **Restituzione alla riattivazione per singola attività, non per oggetto** (T-200).

Fatti 1 e 2, il problema non avrebbe più porte ovvie: la parte verificata non potrebbe più toccare né la persona né la natura del dovere.

**Per il proprietario: quanto è sicura oggi.**
- **Chiusi:** T-196 (l'auditor non verifica azioni operative: 400 alla nomina, 403 alla verifica) e T-198 (invito con attività, rifiuto, vista minima, rimozione solo dal CAIO non verificato o dal vertice).
- **T-197:** chiuso in parte.
- Restano:
  - **T-199 (Alta).** Il responsabile di un impiego rinomina la verifica anticipata affidata all'auditor. Quando lei carica la sua prova (il lavoro che le è stato chiesto), risulta «esecuzione operativa» e per 24 mesi non può più verificare l'impiego. In più il punto perde la sua verifica anticipata e al prossimo allarme ne nasce un'altra.
  - **T-200 (Bassa).** Alla riattivazione restano al sostituto anche le attività che non ha mai toccato, se ha lavorato su un'altra attività dello stesso oggetto. Provato: 49 richieste di prove trattenute per una sola risposta.

**Rete con dati veri: no**, finché non sono fatti i punti 1–2 e T-199. **Demo con dati finti: sì.**

### 0.1 Stato di ogni difetto

| Difetto | Stato | Dove |
|---|---|---|
| T-154 … T-195 | Chiusi (T-166 con riserva) | §0.I e precedenti |
| T-196 l'auditor nominata verificatrice di un'azione operativa | **Chiuso** | §0.2 |
| T-197 le attività riassegnate non tornano | **Chiuso in parte**: tornano solo quelle non toccate per oggetto → T-200 | §0.2 |
| T-198 la squadra come blocco silenzioso | **Chiuso** | §0.2 |
| **T-199** verifica anticipata riconosciuta dal titolo, modificabile dal verificato | **Aperto (Alta)** | §0.3 |
| **T-200** «lavorata» valutata sull'oggetto, non sull'attività | **Aperto (Bassa)** | §0.3 |

### 0.2 Riprova, difetto per difetto

**T-196: chiuso.**
- Su AZ-2026-0004 (azione operativa su Selezione CV): `PATCH {verifierId: Elena}` → 400 `AUDITOR_NOT_ASSIGNABLE`; `PATCH {ownerId: Elena}` → 400.
- Elena che verifica un'azione operativa → 403 (dal codice; in `to_verify` non le compare).
- `[T-196 riprova]` passa.
- Il trucco del titolo per far diventare l'auditor **responsabile** non passa: la rotta salta la guardia, ma il servizio rifiuta l'auditor tra i responsabili (400 `ownerId`). Nel database invece passa (§0.5).

**T-197: chiuso in parte.** Scenario di Marco, 55 attività:
1. disattivazione → 54 passano a Fabio;
2. Fabio risponde a una sola richiesta di prove;
3. doppia disattivazione e doppia riattivazione → 204, nessun errore;
4. tornano a Marco solo i 2 dati mensili (1 doppione nel conteggio per categoria e oggetto).

Restano a Fabio:
- 49 richieste di prove mai toccate, con il motivo «ci ha già lavorato»;
- il progetto della sorveglianza, per scelta («affidata al CAIO»);
- l'azione del rilievo, per scelta dichiarata.

Effetto collaterale: Fabio, che ora risponde alle richieste di prove di 013, diventa parte verificata e l'annullamento delle verifiche su 013 passa al vertice (verificato anche nel trigger).

**T-198: chiuso.**
- L'invitato riceve attività e avvisi; legge `access: 'minimal'` (senza criteri, prove, rilievi né storia); non carica documenti (403).
- Marco non accetta né rifiuta per altri (409 `NO_INVITATION`).
- Non tolgono dalla squadra: Marco (verificato), Elena (conduce), Laura, Roberto dove decide Fabio → tutti 403 SoD-AUD-9.
- Fabio non toglie chi conduce (400); motivazione corta → 400.
- Su SmartHub Fabio → 403 e Roberto → 200.
- Corsa accetta/togli → 200/200, stato finale «tolta». Dopo la rimozione: accetta 403, dichiara 403, reinvito 400, lettura 403.
- Dichiarare l'indipendenza vale come accettazione; dopo non si rifiuta più (409).
- Il blocco SoD-AUD-7 spiega chi ha messo in squadra, quando e come si scioglie.
- Trigger come `agh_app`: rimozione da Elena → SoD-AUD-9; `removed → pending` rifiutata; DELETE negato.

**Residui e regressioni.**
- **Annullamento:** il trigger ora rifiuta chi non è ammesso (Laura → SoD-AUD-8).
- **Squadra nel database:** un rifiuto «per conto d'altri» via SQL (`pending → declined`) passa: il database non può sapere chi agisce.
- **Ruolo:** `agh_app` non può cambiare il ruolo degli utenti (permesso negato). L'auditor «che cambia ruolo» non è raggiungibile.
- **Nessuna regressione nei codici** delle risposte già provate: `v22` + `v23` sono 54/54 prima delle nuove prove.

### 0.3 Difetti nuovi

**T-199 (Alta) — La natura della verifica anticipata è il suo titolo, e il titolo lo cambia il verificato.**
- **Dove:**
  - `domain/policy.ts` `originOfAction`, `assurance/model.ts:83` `isEarlyVerification`, `oversight/service.ts` `earlyVerificationOf` (`like 'Verifica anticipata%'`);
  - trigger `mvp2_can_assign_guard` (0025);
  - `actions/service.ts` `patchAction`: titolo modificabile fino alla prima prova da chi ha titolo sull'origine.
- **Passi provati** (p91):
  1. Laura, responsabile di Supporto Clienti, importa dati in allarme su DP-012-01 → nasce AZ-2026-0012 «Verifica anticipata dell'effettività…», responsabile Elena;
  2. Elena apre una verifica sull'impiego → 201;
  3. Laura cambia il titolo in «Riesaminare i casi di ottobre…» → 200;
  4. Elena carica la sua prova → 201;
  5. una nuova verifica sull'impiego → 403 `INDEPENDENCE_CONFLICT` (`action_execution`), e quella aperta torna a «Indipendenza» («Non puoi verificare questo sistema»);
  6. `earlyVerification` del punto diventa `null`.
- **Correzione:** una classificazione immutabile (origine o dovere fissati alla creazione e bloccati dal trigger), nessuna modifica del titolo da parte del verificato su un'azione affidata all'auditor, deduzione coerente con l'assegnazione (§0.0, punti 1–2).
- **Test:** `[DIFETTO T-199]` in `v23` (fallisce finché la ridenominazione è 200).

**T-200 (Bassa) — «Il sostituto ci ha già lavorato» si valuta sull'oggetto, non sull'attività.**
- **Dove:** `domain/assignments.ts` `returnHandoffs`: un evento qualsiasi del sostituto con `entity_id` uguale all'oggetto dell'attività (per le richieste di prove, la verifica) trattiene tutte le attività di quell'oggetto.
- **Passi:**
  1. due richieste di prove a Marco su una verifica;
  2. disattivazione;
  3. Fabio risponde alla prima;
  4. riattivazione: la seconda resta a Fabio.

  Scenario grande: 49 su 50.
- **Correzione:** confrontare l'atto con l'attività o con il suo oggetto preciso (`requestId`), non con la verifica.
- **Test:** `[DIFETTO T-200]` in `v23`.

### 0.4 Numeri dell'undicesima riprova
- `v22` + `v23` prima delle nuove prove: 54/54.
- Dopo l'aggiornamento: 54 passati e 3 falliti. Due sono attesi (`[DIFETTO T-199]`, `[DIFETTO T-200]`). Il terzo, `[T-173 riprova]` di `v22`, è fallito una volta e poi è passato da solo: è transitorio.
- Suite nera completa: 577 passati, 14 saltati (gli attesi), 2 falliti (`[DIFETTO T-199]`, `[DIFETTO T-200]`), su 593; 638 s; log in `tests/.sec-env/full-run-r11.txt`.

### 0.5 Rischi residui e non provato
- **Con le credenziali `agh_app`:**
  - la versione di un punto avanza ancora, inserendo un'attività `oversight_approval` finta (`done`, `approve`, completata dal vertice) e poi con i due UPDATE: provato, versione 1 → 2;
  - via SQL un'azione rinominata «Verifica anticipata…» accetta l'auditor come responsabile (il trigger legge il titolo);
  - `task_handoffs` è riscrivibile (UPDATE ammesso);
  - un rifiuto d'invito si scrive per conto d'altri.
- **Osservazioni:** l'invitato legge l'attività del passo della verifica, che mostra i nomi della squadra; `requests` è nella vista minima (vuoto nel caso provato).
- **Non provato:**
  - persone e ruoli di MVP 3 e `assessorUserId` come canale (servono raccolte dati dei lavoratori). Dal codice non sono fonti di coinvolgimento;
  - il ritorno di un'attività a chi nel frattempo è diventato in conflitto (ad esempio un'approvazione a chi ha progettato);
  - il sostituto a sua volta disattivato prima della riattivazione;
  - la restituzione tra tenant (`task_handoffs` è sotto RLS);
  - la ripresa nel giro giornaliero con un nuovo auditor;
  - la scansione del registro eseguita davvero (il test di backend non è stato lanciato: `backend/` resta intoccato).

---

## 0.J Decima riprova (audit-0.5.0, sorv-0.3.1, auth-0.1.6)

Istanza 3100 con le migrazioni fino a `0024_t192_t195.sql`, seed di base, della sorveglianza e delle verifiche. Prove manuali nello scratchpad (p82, p83, p85) e in `tests/.sec-env` (p84 sospensione, p86 contestazioni e attività, p87, p88 squadra; cancellate a fine giro), prove SQL come `agh_app` su `agh_sec`, poi `v22` + `v23` e la suite nera completa con il modello finto.

### 0.0 Giudizio d'insieme: le regole d'indipendenza sono solide?

**Non ancora, e il motivo è strutturale.** Ogni correzione chiude bene il varco segnalato:
- in questa riprova la sospensione, l'annullamento motivato, la ripresa, le contestazioni e gli aggregati del vertice reggono a tutti gli attacchi diretti;
- la guardia sugli incarichi regge dove è chiamata.

Ma da quattro giri lo stesso difetto torna da una porta diversa:

| Giro | Difetto | Porta usata |
|---|---|---|
| 7ª | T-183 | legami dichiarati |
| 8ª | T-189 | registro dei coinvolgimenti |
| 9ª | T-192 | coinvolgimenti dedotti da un incarico |
| 10ª | **T-196** | un atto «proprio» indotto: l'auditor nominata verificatrice di un'azione |

Il difetto è sempre lo stesso: **la parte verificata decide chi la può verificare.** La gravità scende (Alta → Media), perché ora serve che l'auditor compia l'atto. La forma però non cambia.

**Causa strutturale.** La domanda «chi può fare che cosa, su che cosa, e perché» ha una risposta diversa in molti punti del codice, e nessun punto la conosce tutta:
- la guardia `assertOperationalAssignable` è chiamata a mano in nove punti; i campi persona che non la chiamano sono varchi muti, senza errore né test che fallisca:
  - `verifierId` delle azioni (creazione, modifica e dichiarazione di esecuzione);
  - persone e ruoli di MVP 3, `assessorUserId`;
  - referente del fornitore;
- gli elenchi dei ruoli ammessi sono per servizio (`VERIFIER_ROLES` comprende l'auditor) e non sanno nulla dell'indipendenza;
- le fonti dei coinvolgimenti sono in `assurance/model.ts`, la visibilità in `canSee*` e `hasOpenTaskOn`;
- i decisori di riserva hanno ciascuno una funzione propria;
- le riassegnazioni dopo la disattivazione stanno in un'altra funzione ancora, che non conosce le regole d'indipendenza (T-197);
- la composizione della squadra produce effetti operativi (blocca gli incarichi) senza che la persona lo sappia (T-198).

**Rimedio proposto.**
1. **Un solo punto di decisione** (`policy.decide(actor, azione, oggetto) → {ammesso, regola, motivo}` e `policy.assignable(persona, dovere, impiego)`), sopra un **modello unico delle relazioni** per impiego: responsabile, progettista, revisore, squadra, parte verificata, coinvolto, vertice di riserva. Servizi, rotte, visibilità, attività e riassegnazioni lo interrogano e non decidono più da soli.
2. **Un registro dichiarativo dei «doveri»**: ogni campo che nomina una persona (`ownerId`, `verifierId`, `assigneeId`, `referentId`, `incidentManagerId`, `suspensionHolderId`, `userId` delle assegnazioni e dei ruoli, `assessorUserId`…) dichiara il dovere che crea. Un **test del codice** elenca:
   - tutti i campi persona degli schemi zod;
   - tutte le colonne che puntano a `users(id)`;
   e fallisce se uno non è nel registro. Così il prossimo campo nuovo non può nascere senza regola.
3. **La regola si applica a chi assegna, non a chi deduce**: un dovere che, eseguito, produrrebbe un coinvolgimento sull'impiego non si assegna a chi conduce o fa parte di una verifica (o è auditor). Non conta solo l'incarico operativo: conta anche il dovere di verificare, approvare o decidere.
4. **Prove nere generate**: la suite costruisce la matrice ruolo × campo persona × impiego dal registro e prova ogni combinazione via HTTP. Il test non dipende dalla fantasia di chi lo scrive.
5. Nel database, una vista o funzione `can_assign(user, duty, system)` usata dai trigger delle tabelle degli incarichi, come rete di sicurezza.

Senza questo rimedio è ragionevole aspettarsi altre varianti a ogni campo persona nuovo.

**Per il proprietario: quanto è sicura oggi.**
- Le regole nuove reggono agli attacchi diretti. Con una sessione vera di amministratore la disattivazione dell'unica auditor **sospende** le verifiche e non le annulla più. Annullano solo:
  - un CAIO non verificato, con una motivazione di almeno 20 caratteri;
  - oppure il vertice.
- Il responsabile dell'impiego riceve 403, il vertice dove non decide 403; due annullamenti in parallelo danno 200 + 409. Alla riattivazione le verifiche riprendono.
- Restano tre buchi:
  - **T-196 (Media).** Il verificato nomina l'unica auditor verificatrice di un'azione operativa sul proprio impiego. Lei riceve l'attività senza alcun avviso. Se verifica, per 24 mesi non può più verificare l'impiego e la verifica già aperta torna a «Indipendenza». La contestazione resta solo un'annotazione: non toglie il conflitto.
  - **T-197 (Bassa).** Disattivare e riattivare una persona sposta per sempre quasi tutte le sue attività al CAIO: 54 su 55 nel caso provato. Alla riattivazione torna solo quella segnalata «manca chi può farlo».
  - **T-198 (Bassa).** L'auditor mette in squadra un collega a sua insaputa e lo rende non incaricabile sull'impiego.

**Che cosa resta da fare prima di metterla in rete, in ordine:**
1. il rimedio strutturale qui sopra, almeno i punti 2 e 3;
2. T-196;
3. T-197 e T-198;
4. intestazioni HTTP del frontend e configurazione di produzione (§0.E, §0.D);
5. **penetration test esterno**.

**Demo con dati finti: sì. Rete con dati veri: no, finché non sono fatti i punti 1 e 2.**

### 0.1 Stato di ogni difetto

| Difetto | Stato | Dove |
|---|---|---|
| T-154 … T-191 | Chiusi (T-166 con riserva) | §0.I e precedenti |
| T-192 coinvolgimento creato dal solo verificato con un incarico | **Chiuso** per gli incarichi coperti dalla guardia; variante sul verificatore → T-196 | §0.2 |
| T-193 disattivare l'unica auditor annulla le verifiche | **Chiuso** | §0.2 |
| T-194 attività ferme su una persona disattivata | **Chiuso per la parte dichiarata**; le attività riassegnate non tornano → T-197 | §0.2 |
| T-195 approvazioni del vertice di riserva invisibili | **Chiuso** | §0.2 |
| Residui: trigger della versione con passo vuoto, tetto delle autodichiarazioni, ordinamenti | **Chiusi** (resta un rischio con le credenziali del database, §0.5) | §0.2 |
| **T-196** l'auditor nominata verificatrice dal verificato | **Aperto (Media)** | §0.3 |
| **T-197** le attività riassegnate non tornano alla riattivazione | **Aperto (Bassa)** | §0.3 |
| **T-198** la squadra come blocco silenzioso | **Aperto (Bassa)** | §0.3 |

### 0.2 Riprova, difetto per difetto

**T-192: chiuso, per i canali coperti dalla guardia.**
- L'auditor non si incarica:
  - Giulia → Elena revisore su DP1: 400 `AUDITOR_NOT_ASSIGNABLE`;
  - Fabio → Elena responsabile di Supporto Clienti: 400;
  - Elena responsabile di un'azione: 400.
- Un membro della squadra non si incarica: Laura → Sara revisore su DP3 mentre Sara è in squadra: 409 `AUDIT_TEAM_MEMBER_NOT_ASSIGNABLE`. Lo stesso per Davide responsabile di 013.
- Un incarico ricevuto e chiuso non esclude dalla squadra.
- `INDEPENDENCE_CONFLICT` riporta fonte, atto, data, oggetto e l'eventuale contestazione.
- Le 12 fonti in `involvementsOf` sono tutte atti dell'interessato, registrati dal server con l'utente della sessione (`declaredDoneBy`, `verifiedBy`, `uploadedBy`, `classifierId` al triage, `authorId`, contenimenti, `importedBy`, `assessedBy`, contributi): nessuna si scrive con un campo del corpo.
- Il buco rimasto è nella guardia, che non copre i doveri di verifica: vedi T-196.

**T-193: chiuso.** Con sessione vera dell'amministratore (TOTP, riautenticazione):
- **Disattivazione di Elena:** tre verifiche passano a `suspended` con `suspendedFrom` e i decisori indicati:
  - Roberto per SmartHub (Fabio è responsabile);
  - Fabio per Supporto Clienti e Analisi Documenti.
- **Annullamento:**
  - Fabio su SmartHub: 403 SoD;
  - Laura su Supporto Clienti, di cui è responsabile: 403 SoD;
  - Roberto dove decide Fabio: 403;
  - motivazione corta: 400;
  - Fabio due volte in parallelo: 200 + 409.
- **Trigger:** `UPDATE ... status='cancelled'` come `agh_app` senza chi e perché viene rifiutato.
- **Riattivazione:** le sospese riprendono dal passo da cui erano partite (criteri, indipendenza); le annullate restano tali. L'attività del vertice si chiude, e Roberto perde la lettura dopo la ripresa.
- **Conflitto d'interessi:** la disattivazione da parte di un amministratore in conflitto marca l'evento `conflictOfInterest` e avvisa il vertice (codice letto; l'avviso non è stato contato).
- **Test:** `[T-193 riprova]` passa.

**T-194: chiuso per la parte dichiarata.**
- Le attività senza sostituto restano segnalate «manca chi può farlo».
- Alla riattivazione l'unica attività rimasta a Marco gli torna, senza doppioni.
- Le altre 54 sono state riassegnate al CAIO e non tornano: vedi T-197.

**T-195: chiuso.**
- `GET /audit/board-decisions`: 200 per CAIO e vertice (2 voci); per l'auditor solo il conteggio (0 voci); 403 per Marco e Paolo; 409 `MODULE_INACTIVE` in Beta.
- `GET /oversight/board-fallbacks`: 200 con l'aggregato senza casi per Paolo; 403 per Chiara e Marco.

**Residui.**
- **Trigger della versione e del giro di progettazione:** con `step` NULL rifiutano (provato come `agh_app`).
- **Contestazioni:**
  - due in parallelo: 201 + 409 `ALREADY_CONTESTED`, poi 409;
  - un terzo che usa la chiave di Elena: 400;
  - il CAIO sul proprio ruolo: 409 `NOT_CONTESTABLE`;
  - la tabella è in sola aggiunta: UPDATE e DELETE negati ad `agh_app`;
  - l'osservazione compare nel 403 della verifica successiva ed è avvisato il CAIO.
- **Tetto di 30 autodichiarazioni:** serializzato con un lock per tenant (letto nel codice, non riempito fino a 30).

### 0.3 Difetti nuovi

**T-196 (Media) — Il verificato fa compiere all'auditor un atto «proprio» che la esclude.**
- **Dove:**
  - `backend/src/actions/service.ts`: `verifierId` in creazione, modifica (riga 373) e `declareDone` (riga 436: `input.verifierId ?? a.verifierId`); `VERIFIER_ROLES` comprende l'auditor;
  - `assurance/model.ts:339`: `action_verification` conta per le azioni non di rilievo.
- **Passi provati** (p83):
  1. su AZ-2026-0004, azione della sorveglianza su Selezione CV con responsabile Giulia, `PATCH /actions/:id {verifierId: Elena}` → 200;
  2. Giulia dichiara eseguita con `verifierId: Elena` → 200;
  3. Elena riceve `action_verification` senza alcun avviso sull'indipendenza;
  4. una verifica di Elena su Selezione CV, aperta prima, è 201;
  5. Elena verifica → 200;
  6. una nuova verifica sull'impiego → 403 `INDEPENDENCE_CONFLICT` (fonte `action_verification`), e quella già aperta torna a «Indipendenza» («Non puoi verificare questo sistema»).
- **Dal codice:** basta il solo responsabile dell'azione, che alla dichiarazione di esecuzione sceglie il verificatore.
- **Correzione:**
  - `verifierId` (e ogni dovere di verifica o decisione operativa sull'impiego) passa dalla guardia: 400 per l'auditor, 409 per chi è in squadra;
  - in alternativa, l'auditor non è tra i `VERIFIER_ROLES` delle azioni che non vengono da un rilievo.
- **Test:** `[DIFETTO T-196]` in `v23` (fallisce finché il PATCH è 200).

**T-197 (Bassa) — Le attività riassegnate non tornano alla riattivazione.**
- **Passi** (p86, p87): Marco ha 55 attività da fare. L'amministratore (Fabio) lo disattiva: le attività passano al CAIO, cioè a Fabio stesso:
  - 50 richieste di prove delle verifiche su 013;
  - progetto della sorveglianza;
  - dati mensili;
  - analisi delle cause;
  - classificazione;
  - verifica di un'azione…

  Fabio lo riattiva: Marco ne ritrova 1, le altre 54 restano a Fabio.
- **Effetto:** due chiamate (con riautenticazione e registro) tolgono a un responsabile tutto il suo lavoro e lo spostano a chi le fa. Il contratto dice «alla riattivazione le attività tornano».
- **Correzione:** alla riattivazione restituire le attività riassegnate per la sola disattivazione e non ancora toccate, ricontrollando la SoD; oppure dirlo nel contratto e mostrarlo all'interessato.

**T-198 (Bassa) — La squadra come blocco silenzioso.**
- **Passi** (p84, p88):
  1. Elena mette in squadra Davide (HR) e Paolo (Security) → 201; il vertice è rifiutato (400);
  2. nessun avviso a Davide (0 notifiche);
  3. Fabio prova a nominare Davide responsabile di 013 → 409 `AUDIT_TEAM_MEMBER_NOT_ASSIGNABLE`, finché la verifica resta aperta o sospesa;
  4. Paolo, in squadra, legge la verifica intera.
- **Correzione:**
  - avviso alla persona aggiunta, con il diritto di rifiutare;
  - squadra limitata a chi ha un titolo per verificare;
  - l'errore 409 nomina la verifica.

### 0.4 Numeri della decima riprova
- `v22` + `v23` dopo un seed nuovo: 52 passati, 1 fallito (`[DIFETTO T-196]`, atteso), 1 saltato.
- Suite nera completa: 574 passati, 15 saltati (i 14 attesi più un salto transitorio: secondo fattore di Laura non accettato, 401), 1 fallito (`[DIFETTO T-196]`), su 590; 671 s.

### 0.5 Rischi residui e non provato
- **Con le credenziali `agh_app`:**
  - la versione di un punto avanza ancora con due UPDATE: prima `step='approval'`, campo libero, poi approvato con versione +1, senza approvazione registrata (provato in una transazione annullata);
  - il trigger dell'annullamento verifica che ci siano chi e perché, non che chi annulla sia ammesso.
- **Accesso dalle attività aperte** (`hasOpenTaskOn`): dà la vista intera della verifica, non una vista minima. Le bozze dei rilievi restano solo alla squadra. Il vertice durante la sospensione vede anche le dichiarazioni d'indipendenza. La lettura si revoca alla chiusura dell'attività (provato per il vertice).
- **Non provato:**
  - la ripresa nel giro giornaliero con un **nuovo** auditor: il seed ne ha uno solo;
  - persone e ruoli di MVP 3 (`person-roles`, `assessorUserId`) come canale verso l'auditor: serve la raccolta dati dei lavoratori;
  - l'avviso `user.deactivation_conflict_of_interest` contato nelle notifiche del vertice (solo letto nel codice);
  - il tetto di 30 autodichiarazioni riempito davvero;
  - un utente che diventa auditor dopo aver ricevuto incarichi, o un auditor che cambia ruolo: nessuna rotta cambia il ruolo;
  - il vertice parte verificata.

### 0.6 Test automatici
- `tests/specs/v23-assurance.test.ts`:
  - `[T-192 riprova]`: auditor → 400, membro della squadra → 409, un incarico ricevuto non esclude;
  - `[T-193 riprova]`: sessione vera di Fabio, sospensione, chi annulla, ripresa;
  - nuovo `[DIFETTO T-196]`.

---

## 0.I Nona riprova (sorv-0.3.0, audit-0.4.0)

Istanza 3100 con le migrazioni fino a `0023_t189_t191.sql`, seed di base, della sorveglianza e delle verifiche. Prove manuali nello scratchpad (p70 … p81) e in `tests/.sec-env` (p74 disattivazioni, p78 riautenticazione; cancellate a fine giro), poi `v22` + `v23` e la suite nera completa con il modello finto.

### 0.0 Per il proprietario: quanto è sicura oggi

Le regole nuove reggono agli attacchi diretti:
- chi ha progettato non approva in nessun giro;
- il vertice approva solo come riserva e vede solo il riepilogo;
- i coinvolgimenti registrati da altri valgono solo con una seconda persona;
- la disattivazione chiude gli incarichi.

Restano quattro buchi:
- **T-192 (Alta).** Il registro a due persone si aggira dall'altra porta. I coinvolgimenti non nascono solo dal registro, ma anche dai dati della sorveglianza (incarichi di revisione, titolare della sospensione, progetto, verifica) e delle azioni. Il responsabile di un impiego incarica l'unica auditor come revisore su un proprio punto e chiude subito l'incarico. Da quel momento lei non può più verificare quell'impiego per 24 mesi. Non serve una seconda persona, nel registro non compare nulla e non c'è revoca possibile.
- **T-193 (Media).** Con una disattivazione e una riattivazione dell'unica auditor, l'amministratore annulla per sempre tutte le verifiche in corso. Qui l'amministratore è il CAIO, che è anche responsabile di SmartHub. L'azione resta nel registro, chiede la riautenticazione e il vertice viene avvisato, ma la riattivazione non restituisce nulla.
- **T-194 (Bassa).** Quando dopo una disattivazione non c'è nessuno ammesso, l'attività resta alla persona disattivata. È il caso della verifica delle quattro condizioni e delle conferme dei coinvolgimenti. La pagina dice «In attesa di Paolo Greco… Non devi fare nulla».
- **T-195 (Bassa).** Le approvazioni del vertice di riserva (il CAIO progetta, il vertice approva) si vedono solo nella storia del punto e nel riepilogo. Non compaiono in indicatori, dashboard o rapporti: un vertice compiacente non spicca.

**Che cosa resta da fare prima di metterla in rete, in ordine:**
1. T-192: i coinvolgimenti che nascono dai dati di chi è verificato devono seguire la stessa regola del registro. In alternativa, chi è auditor non si incarica come revisore, titolare della sospensione o responsabile di azioni.
2. T-193: una verifica non si annulla per una disattivazione momentanea. Si sospende e riparte con la riattivazione, oppure l'annullamento lo conferma una seconda persona.
3. T-194, T-195.
4. Intestazioni HTTP del frontend e nuovo build (§0.E); configurazione di produzione (§0.D).
5. **Penetration test esterno.**

### 0.1 Stato di ogni difetto

| Difetto | Stato | Dove |
|---|---|---|
| T-154 … T-188 | Chiusi (T-166 con riserva) | §0.H e precedenti |
| T-190 il CAIO approva il proprio progetto dopo il rimando | **Chiuso** | §0.2 |
| T-189 registro dei coinvolgimenti usato dal verificato | **Chiuso per il registro**; aggirato dai coinvolgimenti dedotti → T-192 | §0.2 |
| T-191 persone disattivate | **Chiuso in parte**: incarichi chiusi, avvisi, giro delle scadenze; resta T-194 | §0.2 |
| Residui: quasi-duplicati, escalation delle ricorrenze, riga del piano approvato | **Chiusi** | §0.2 |
| **T-192** coinvolgimento creato dal solo verificato con un incarico della sorveglianza | **Aperto (Alta)** | §0.3 |
| **T-193** disattivare e riattivare l'unica auditor annulla le verifiche | **Aperto (Media)** | §0.3 |
| **T-194** attività ferme su una persona disattivata | **Aperto (Bassa)** | §0.3 |
| **T-195** approvazioni del vertice di riserva invisibili negli aggregati | **Aperto (Bassa)** | §0.3 |

### 0.2 Riprova, difetto per difetto

**T-190: chiuso.**
- Punto A su Scoring progettato da Fabio, Laura e Marco e verificato da Paolo: l'approvazione va al vertice (Roberto) con il fatto `board_fallback`.
  - Progettisti e verificatore, se provano a decidere, ricevono 403/404, anche solo per rimandare.
  - Il ricalcolo: Laura e Roberto 403, Beta 409, un campo in più 400, Fabio 200; l'approvazione resta a Roberto.
  - Roberto approva → 200, e la storia registra `oversight.approver_board_fallback`.
- Progetto salvato dal solo Fabio:
  - l'approvazione va a Roberto; Roberto rimanda e si apre il giro 2, in cui nessuno risalva il progetto;
  - l'approvazione resta a Roberto, Fabio continua a ricevere 403/404 per approvare, approvare con condizioni o respingere, il suo ricalcolo non la riporta a lui;
  - il riepilogo mostra il giro 2 e Fabio tra i progettisti.
- Senza vertice: con Roberto disattivato dall'amministratore (sessione vera), l'approvazione va a Fabio come custode, con `allowedActions: ['request_integration']`.
  - Approvare, approvare con condizioni o respingere → 403 `SEGREGATION_OF_DUTIES`; rimandare → 200.
- `GET …/approval-brief`:
  - al vertice assegnatario risponde 200, senza documenti (`evidenceDocumentId: null`) e senza motivazioni;
  - il vertice su un altro punto riceve 403, procurement 403, il punto di Beta 404;
  - il dettaglio del punto resta 403 per il vertice.
- Database (come `agh_app`): `design_round` +1 senza cambiare passo, o +2, → negato. Contributi: cancellazione negata.
  - Due residui, che richiedono le credenziali del database: +1 insieme al passaggio approvazione → progettazione riesce, e `version` +1 riesce (azzera i contributori, che si contano per versione).

**T-189: chiuso per il registro, aggirato altrove (T-192).**
- Chi può proporre:
  - Laura (responsabile 012) e Fabio (responsabile 014) → 403 `SoD-AUD-5`;
  - Marco, Paolo, Roberto ed Elena (per altri) → 403.
- Proposta di Fabio su Elena (012): `proposed`, non conta (la verifica su 012 parte → 201), chi conferma è Roberto.
  - Non possono confermare Fabio, Elena, Laura, Paolo e Marco (403, con `details.confirmers`); Anna 409.
  - Conferma e rifiuto in parallelo → 200 + 409. Dopo la conferma, la verifica su 012 → 403.
- Revoca:
  - richiesta di Elena → 403, di Laura → 403 SoD; Fabio → 202;
  - Fabio non conferma la propria richiesta (403); la conferma Roberto (200) e la verifica riparte (201).
- Auto-dichiarazione: conta subito (201 `confirmed`) e blocca la verifica. Elena non può revocarla (403); Fabio può chiederne la revoca (202, la conferma Roberto).
- Osservazione della persona interessata: una volta sola (la seconda → 409 `ALREADY_NOTED`); da altri → 403.
- Tetto delle proposte:
  - Fabio su 12 bersagli diversi: 9 + la richiesta di revoca già aperta = 10, poi 409;
  - Laura sulla stessa persona: 8 + 2 di Fabio = 10, poi 409.
  - Cambiare bersaglio non aggira il tetto di chi propone.
- Esclusione senza dichiarazione:
  - chi è in conflitto nel registro si esclude (200, solo una volta); ammetterlo → 400;
  - un membro senza conflitto non si esclude (400);
  - l'escluso non rientra in squadra (400) e non dichiara (403).
- Lettura del registro: gli altri ruoli ricevono 200 con le sole voci che li riguardano (Marco 1, Giulia 1); il vertice solo quelle da decidere; Beta 409.
- Database (come `agh_app`):
  - un inserimento `confirmed` fatto da un altro → negato; la conferma di chi propone → negata;
  - con le credenziali del database restano possibili una conferma da un terzo qualsiasi e una finta auto-dichiarazione: residuo noto, serve l'accesso al database.
- *Regola (non difetto):* due persone bastano. Il CAIO e l'unico membro del vertice, insieme, possono sempre escludere l'unica auditor da qualsiasi impiego che non sia del CAIO.

**T-191: chiuso in parte.**
- Disattivazione con la rotta vera:
  - gli incarichi di revisione si chiudono (Davide: `validUntil` = oggi, `userActive: false`);
  - le voci di registro presenti sono `oversight.assignment_ended`, `user.deactivation_followup` e `auth.user_disabled`;
  - il CAIO riceve l'avviso «Persone disattivate: …».
- La riattivazione non restituisce nulla, come da regola.
- Le approvazioni del vertice disattivato passano al custode e tornano al vertice con il giro delle scadenze (≤5 minuti). Alla riattivazione non si ricalcola subito: è un'osservazione.
- Giro delle scadenze: con Sara resa non attiva senza la rotta, il punto mostra subito «Sara … è disattivato: il suo incarico non conta» e «Manca un revisore attivo»; dopo il giro l'incarico è chiuso.
- Riautenticazione: con una sessione dell'amministratore aperta da 315 s, la disattivazione → 403 `REAUTH_REQUIRED`.
- Chi conduce viene disattivato e non c'è un'altra auditor: le verifiche vengono annullate e il CAIO e il vertice ricevono un avviso per ciascuna.
- Vedi T-193 e T-194.

**Residui: chiusi.**
- Quasi-duplicati dei criteri → 400: alfabeto cirillico, greco, accenti, ordine delle parole, caratteri a larghezza zero, caratteri a larghezza piena. Passano, ed è accettabile, una parola in più, un sinonimo e un plurale.
- Ricorrenze: conteggio 1, 2, 3; alla terza scatta l'escalation (una volta) al vertice, perché il CAIO è responsabile dell'impiego.
  - Fabio la completa → 403; una motivazione corta → 400; il vertice → 200.
  - Nel database il conteggio non torna indietro e l'escalation non si riscrive.
- Riga del piano approvato: scollegare una verifica non annullata, ricollegarla altrove o collegare una verifica estranea → negato dal trigger.
- Attività del vertice: `audit_risk_acceptance` viene creata (completarla dall'attività → 409 `COMPLETE_FROM_OBJECT`) e si chiude quando Fabio decide l'azione.

**Prestazioni e cache.**
- 1.500 auto-dichiarazioni (nessun tetto) non rallentano le rotte.
- Tempi prima e dopo, in ms: panoramica 100/69, verifica 68/76, registro 76/111, attività 178/283, dashboard 444/517, piano 50/62.
- La cache è legata all'istantanea del mondo di una sola richiesta (`WeakMap` sulla `World`): non serve dati di un altro tenant né stantii.
- *Osservazione:* le auto-dichiarazioni non hanno tetto. Una persona può riempire il registro: è solo rumore, non un blocco.

### 0.3 Difetti nuovi

**T-192 (Alta): il verificato crea da solo un coinvolgimento con i dati della sorveglianza.**
- Passi:
  1. Giulia (responsabile di Selezione CV) incarica Elena, unica auditor, come `second_reviewer` su DP-011-01 → 201.
  2. Elena avvia una verifica su Selezione CV → 403 `INDEPENDENCE_CONFLICT` («esamina le decisioni…»).
  3. Giulia chiude subito l'incarico (`validUntil` = oggi) → 200. La verifica resta impossibile (403): l'incarico conta dalla sua fine, per 24 mesi.
  4. Nel registro dei coinvolgimenti non compare nulla: niente revoca, niente seconda persona.
- Lo stesso vale con una persona della squadra: Laura incarica Sara su DP-012-01 e Sara non entra più nelle squadre su Supporto Clienti.
- Causa: `involvementsOf` (`assurance/model.ts`) deduce i coinvolgimenti dai dati che il verificato stesso scrive:
  - incarichi di revisione;
  - titolare della sospensione;
  - progetto;
  - verifica delle quattro condizioni;
  - responsabile di azioni e incidenti.
- Correzione suggerita:
  - un auditor non si incarica come revisore o titolare della sospensione, e non diventa responsabile di azioni su impieghi altrui;
  - in alternativa, i coinvolgimenti dedotti da scritture del verificato contano solo dopo la conferma di una seconda persona, come quelli del registro, e compaiono nel registro.
- Test: `[DIFETTO T-192]` in `v23`.

**T-193 (Media): la disattivazione momentanea dell'unica auditor annulla le verifiche.**
- Passi:
  1. L'amministratore (Fabio, CAIO e responsabile di SmartHub) disattiva Elena → 204.
  2. Ogni verifica che lei conduce prima del rapporto viene annullata (VER-2026-022 su SmartHub, insieme alle altre).
  3. Riattivazione → 204: le verifiche restano annullate.
- Controlli che reggono: riautenticazione recente (dopo 315 s → 403 `REAUTH_REQUIRED`), voce di registro, avviso al CAIO e al vertice.
- Effetto: chi amministra gli accessi chiude le verifiche indipendenti in corso, anche sul proprio impiego, con due clic.
- Correzione suggerita: la verifica si sospende invece di annullarsi, e si annulla solo se la persona resta disattivata (per esempio dopo il giro del giorno dopo) o con la conferma di una seconda persona.

**T-194 (Bassa): attività ferme su una persona disattivata.**
- Passi:
  1. Punto A su Scoring progettato da Fabio, Laura e Marco: la verifica delle quattro condizioni va a Paolo.
  2. Si disattiva Paolo: l'attività resta a lui, perché nessun altro è ammesso, e la pagina del punto dice «In attesa di Paolo Greco… Non devi fare nulla per ora».
- Lo stesso succede con le 10 conferme di coinvolgimento del vertice disattivato: restano a Roberto, perché Fabio, che le ha proposte, non è ammesso.
- Correzione suggerita: in questi casi la pagina dice «manca chi …» con l'uscita reale (riattivare o aggiungere una persona) e avvisa il CAIO.

**T-195 (Bassa): approvazioni del vertice di riserva non visibili negli aggregati.**
- `board_fallback` e `oversight.approver_board_fallback` compaiono solo in `oversight/service.ts` e `oversight/view.ts`, cioè nella storia del punto, nel riepilogo e nelle attività.
- Indicatori, dashboard e rapporti non contano i punti approvati dal vertice perché chi approva di solito aveva progettato.
- Correzione suggerita: un conteggio nella panoramica della sorveglianza e nel rapporto per il vertice («N controlli approvati come riserva: progettati dal CAIO»).

### 0.4 Numeri della nona riprova

- `v22` + `v23` su un seed pulito: **51 passati, 1 saltato** (il test `[DIFETTO T-192]` saltava perché Paolo era già in conflitto; corretto usando Sara e verificato: fallisce come atteso).
- Suite nera completa con il modello finto, su un seed pulito: **572 passati, 15 saltati, 1 fallito** su 588 test (39 file, 479 s).
  - Il fallito è `[DIFETTO T-192]`, atteso. Tutti i test `riprova` sono verdi, compreso il custode senza vertice con la sessione dell'amministratore.
  - Saltati: i 14 attesi più la prova CSRF di Laura in `v22`. È saltata per un 429 sul secondo fattore, cioè per il limite dei tentativi raggiunto dalle prove di accesso precedenti, ed è passata nell'esecuzione `v22` + `v23` isolata.
  - Nessun timeout a raffica.
  - Esito completo in `tests/.sec-env/full-run-r9.txt`.

### 0.5 Non provato

- Passaggio di chi conduce a un'altra auditor: Alfa ne ha una sola, e quindi c'è solo l'annullamento.
- Riapertura della verifica anticipata dopo l'annullamento: VER-2026-002 era già chiusa.
- Vertice verificato (nessun membro del vertice è responsabile di un impiego).
- `/users/:id/disable` in modalità completa, senza intestazione dimostrativa: provato con la sessione vera in modalità mista.
- Frontend.

### 0.6 Test automatici

- `tests/specs/v22-oversight.test.ts`, test riscritti:
  - `[T-180/T-190 riprova]`: vertice di riserva, riepilogo, ricalcolo;
  - `[T-190 riprova]`: giro 2 senza Fabio;
  - `[T-190 riprova]`: senza vertice, custode che può solo rimandare, con la sessione dell'amministratore;
  - `[T-181 riprova]`.
- `tests/specs/v22-oversight.test.ts`, ordine dei test: `ensureDavideReviewer()` ricrea l'incarico di Davide nelle prove S.2, così non dipendono dall'ordine dopo la disattivazione di v19.
- `tests/specs/v23-assurance.test.ts`: `[T-189 riprova]` e nuovo `[DIFETTO T-192]`.
- `tests/src/v19.ts`: segreto TOTP di prova e ultimo passo usato in `tests/.sec-env/admin-totp.json` (ignorata da git), così la sessione dell'amministratore si apre anche nei file successivi.
- `[T-173 riprova]`: non toccato. Il timeout segnalato è compatibile con la sospensione del PC.

---

## 0.H Ottava riprova (audit-0.3.0, sorv-0.2.3, auth-0.1.5)

Istanza 3100 con le migrazioni fino a `0022_assurance_t183_t188.sql`, seed di base, della sorveglianza e delle verifiche. Prove manuali nello scratchpad (p60 … p68b, cfg-probe8, p65 … p67 con la sessione vera dell'amministratore), poi `v22` + `v23` e la suite nera completa con il modello finto.

### 0.0 Per il proprietario: quanto è sicura oggi

Le otto correzioni dichiarate reggono agli attacchi diretti (varianti del testo, ruoli sbagliati, altra organizzazione, 10–20 richieste in parallelo). Ma due correzioni hanno aperto strade nuove:

- **T-190 (Alta):** la correzione di T-181 permette al CAIO che ha progettato **da solo** un punto di categoria A di approvarlo lui stesso. Basta che, come custode, lo rimandi: si apre un «giro» nuovo, i progettisti del giro precedente non contano più, e alla seconda approvazione il suo «approva» passa. Il progetto resta identico, scritto da lui. **È un aggiramento di SoD-OVS-2** (chi progetta non approva), proprio sui punti più rischiosi.
- **T-189 (Media):** il registro dei coinvolgimenti, introdotto per T-183, si usa come arma. Chi è verificato (Compliance o CAIO responsabile di un impiego) registra da solo un coinvolgimento finto dell'unica auditor sul proprio impiego: la verifica in corso si blocca o si annulla, e nessuna verifica nuova si può avviare su quell'impiego.
- **T-191 (Bassa):** se si disattiva un revisore della sorveglianza, il punto lo mostra ancora attivo senza avvisi; le attività della sorveglianza del responsabile disattivato restano a lui.

**Che cosa resta da fare prima di metterla in rete, in ordine:**
1. Correggere T-190 (i progettisti di tutti i giri, o almeno chi ha scritto il progetto in vigore, non approvano mai).
2. Correggere T-189 (chi risponde dell'impiego verificato non registra coinvolgimenti su quell'impiego; meglio una seconda persona).
3. T-191 e i residui bassi (§0.5).
4. Intestazioni HTTP del frontend e nuovo build (§0.E); configurazione di produzione (§0.D).
5. **Penetration test esterno**, con i presidi Sorveglianza e Verifiche nel perimetro.

### 0.1 Stato di ogni difetto

| Difetto | Stato | Dove |
|---|---|---|
| T-154 … T-180 | Chiusi (T-166 con riserva) | §0.G e precedenti |
| T-181 ciclo del custode dopo il rimando | **Chiuso**, ma la correzione apre T-190 | §0.2 |
| T-182 TLS verso il database | **Chiuso** (provato con lo script, non con un avvio vero) | §0.2 |
| T-183 indipendenza: legami dichiarati | **Chiuso**; il registro apre T-189 | §0.2 |
| T-184 segno «di legge» dei criteri | **Chiuso** (residuo Basso: quasi-duplicati) | §0.2 |
| T-185 il responsabile accetta il rischio sul proprio impiego | **Chiuso** | §0.2 |
| T-186 «ricorrente» | **Chiuso** | §0.2 |
| T-187 scritture non serializzate | **Chiuso** | §0.2 |
| T-188 non pertinenza in parallelo | **Chiuso** | §0.2 |
| **T-189** registro dei coinvolgimenti usato dal verificato | **Aperto (Media)** | §0.3 |
| **T-190** il CAIO approva il proprio progetto dopo il rimando | **Aperto (Alta)** | §0.3 |
| **T-191** revisore disattivato ancora «attivo» | **Aperto (Bassa)** | §0.3 |

### 0.2 Riprova, difetto per difetto

**T-183 — chiuso.**
- `hasOtherLinks:false` con un testo → 400; `hasOtherLinks` stringa o numero → 400.
- Varianti di «nessuno»: `NESSUNO.`, ` no `, `None`, `nessuna`, spazio non separabile → «indipendente». `nessun0`, carattere a larghezza zero, `nein`, `non ne ho` → 400. «Nessuno, ma sono sposata…» → `to_assess`.
- Passo bloccato (409) finché il legame non è valutato.
- Valuta solo il CAIO senza conflitti (Fabio). Elena (conduce), Laura (responsabile), Davide, Chiara, Paolo → 403. Roberto (board) 403 perché un CAIO libero c'è. Anna (Beta) 409.
- Ammissione ed esclusione in parallelo → 200 + 409 `ALREADY_ASSESSED`.
- Il testo di `otherLinks` non compare a Laura, Paolo, Roberto e Marco, in nessuna vista: verifica, storia, registro dell'impiego, attività, panoramica. Lo vedono solo chi valuta (Fabio) e chi l'ha scritto (Chiara).
- Registro dei coinvolgimenti:
  - GET 200 per CAIO, Compliance, Security e Auditor, 403 per gli altri;
  - registrano solo CAIO e Compliance; nessuno revoca un proprio coinvolgimento;
  - tipo inventato, data futura, impiego o persona di Beta → 400; `recordedBy` nel corpo → 400; revoca di un ID di Beta o inesistente → 404;
  - nel database: cancellazione e «de-revoca» negate.
  - Ma vedi **T-189**.

**T-184 — chiuso, residuo Basso.**
- I criteri di legge restano (chiave conservata) anche se la lista nuova li omette.
- Il testo di un criterio di legge non si riscrive attraverso la sua chiave.
- Duplicati esatti, con maiuscole diverse o con punteggiatura diversa → 400.
- `isLegalBreach` nel corpo → 400; il segno non si cambia dopo.
- **Residuo (Basso):** i quasi-duplicati passano come criteri nuovi «non di legge»: omoglifi cirillici, una parola in più, parole in ordine diverso. Non toglie il segno all'originale, che resta; crea solo confusione nelle carte.

**T-185 — chiuso.**
- Sull'impiego del CAIO (SmartHub): accettazione del rischio di Fabio → 403 `RISK_ACCEPTANCE_UNAVAILABLE` (SoD-AUD-4); da `/actions/:id/accept-risk` → 409 `DECIDE_FROM_FINDING`; Laura 403.
- Decide il vertice (Roberto):
  - vede il rilievo (200), ma non la verifica, l'osservazione del seed né l'azione;
  - azione o non pertinenza dal vertice → 403; scadenza dell'accettazione oggi → 400;
  - rischio del vertice e azione in parallelo → 200 + 409.
- Su Analisi Documenti (Marco): Marco e Roberto 403, Fabio 200.
- *Osservazione:* il vertice non riceve un'attività per la decisione che gli spetta; la trova solo aprendo il rilievo.

**T-186 — chiuso.**
- «Ricorrente» riapre la stessa azione: aperta, scadenza 30/12/2026, verificatrice Elena, rilievo `in_progress`, `recurrent=true`, segno di legge conservato.
- Senza una prova nuova, «conclusa» → 409 `PROOF_REQUIRED`; la prova vecchia non basta.
- PATCH del verificatore o della scadenza → 400; il responsabile non accetta il rischio sulla propria azione (403).
- Indicatori: I-VER-4 0/1, I-VER-2 = 1.
- *Osservazione:* le ricorrenze non hanno un tetto (ciclo infinito possibile, ma ogni giro richiede una prova nuova e la verifica dell'auditor).

**T-187 / T-188 — chiusi.**
- Con 10–20 richieste in parallelo ogni corsa è serializzata: un successo, gli altri 409, 400 o 429.
- Quote: esattamente 30 file per persona (verifiche e sorveglianza); rilievi esattamente 100.
- Nessun 500, nessuno stallo del database. Ordine dei blocchi: piano → verifica → rilievo.

**T-181 — chiuso, ma vedi T-190.** Dopo il rimando del custode, se il progetto lo rifà il responsabile, l'approvazione esce dal ciclo (il test `[T-181 riprova]` è verde).

**T-182 — chiuso.** `dbUrlProblems` legge l'indirizzo come il driver:
- remoto senza `sslmode`, `ssl=false`, `sslmode=allow/prefer/disable`, `?host=` remoto dentro un indirizzo locale → rifiutati;
- `localhost`, `127.0.0.1`, `[::1]`, `sslmode=require/verify-full` → accettati.
- Provato chiamando la funzione, non con un avvio vero in produzione.

**Disattivazione degli utenti (auth-0.1.5), con la sessione vera dell'amministratore.**
- Controlli della rotta:
  - senza sessione (solo `X-Demo-User`) → 403;
  - senza token CSRF → 403 CSRF;
  - utente di Beta → 404;
  - se stesso → 409.
- Effetti:
  - Roberto disattivato: l'approvazione del piano passa a Fabio e resta a lui anche dopo la riattivazione;
  - Elena, unica auditor, disattivata: una verifica ancora al passo dei criteri viene annullata e resta annullata dopo la riattivazione; VER-2026-001 (follow-up) mantiene Elena come responsabile;
  - un utente disattivato, via intestazione dimostrativa → 401.
- La riattivazione rimette `active`, non riassegna nulla.
- *Osservazione:* se il presidio delle verifiche è spento al momento della disattivazione, quando lo si riaccende non si ricalcola nulla finché non gira il lavoro giornaliero.
- Vedi **T-191**.

**Altre correzioni dichiarate.**
- Origini multiple alla creazione di una verifica (`planItemId`+`systemId`, `systemId`+`originRef`) → 400.
- `perimeter/refresh`:
  - su un piano proposto → 409 `PLAN_NOT_DRAFT` per tutti; su un piano di Beta → 404/409; corpo con campi → 400;
  - sulla bozza 2028: solo l'auditor (200); CAIO, Compliance e board → 403.
- Piano corrente: con un piano 2028 generato, panoramica e dashboard restano sul 2027.
- Trigger del piano approvato (come `agh_app`, dopo l'approvazione del vertice):
  - riscrivere decisioni, stato o rango → negato;
  - **ma** `engagement_id` di una riga si azzera (osservazione in §0.5).
- Database come `agh_app`:
  - cambio di ruolo di un utente → negato;
  - `active` di un utente di Beta → negato dal trigger;
  - riscrittura della valutazione d'indipendenza → negata.

### 0.3 Difetti nuovi

**T-189 — Media — il registro dei coinvolgimenti si usa come arma dal verificato.**
- Passi:
  1. Laura (Compliance, responsabile di «Supporto Clienti») registra Elena come `approver` su quell'impiego: `POST /audit/involvements` → 201 `affectedEngagements: ['VER-2026-003']`.
  2. La dichiarazione di Elena esce `not_independent`; il passo è bloccato (409).
  3. Elena (o il CAIO) la esclude: la verifica è **annullata**.
  4. Qualsiasi verifica nuova su Supporto Clienti → 403 `INDEPENDENCE_CONFLICT`.
  5. Lo stesso fa Fabio (CAIO, responsabile di SmartHub): Elena non può più verificare SmartHub.
- Causa:
  - `recordInvolvement` non controlla che chi registra non sia il responsabile o il verificato dell'impiego;
  - non serve una seconda persona;
  - chi registra può anche revocare i coinvolgimenti registrati da altri sul proprio impiego.
- Effetto: chi deve essere verificato blocca la propria verifica, senza traccia di conflitto d'interessi.
- Correzione suggerita: rifiutare (403 SoD) la registrazione e la revoca da parte di chi risponde dell'impiego, o di chi ha un coinvolgimento sullo stesso impiego. Meglio ancora una conferma di una seconda persona, prima che un coinvolgimento annulli una verifica in corso.
- Test: `[DIFETTO T-189]` in `v23` (fallisce finché c'è).

**T-190 — Alta — il CAIO approva il proprio progetto dopo il proprio rimando (SoD-OVS-2 aggirata).**
- Passi (Scoring, SYS07, responsabile Marco):
  1. Fabio crea un punto di categoria A ed è l'unico a salvare il progetto.
  2. Marco completa i passi «identifica» e «progetta» senza salvare nulla.
  3. Laura verifica; l'approvazione va a Fabio come custode; il suo «approva» → 403.
  4. Fabio, come custode, rimanda: `request_integration` → 200, si apre il giro 2.
  5. Marco completa di nuovo il passo «progetta» senza salvare (caso A), oppure risalva il progetto identico (caso B).
  6. Laura verifica di nuovo; l'approvazione va a Fabio → approva **200**: il punto è approvato.
- Causa: `loadContributors` conta solo il giro corrente (`design_round`), e il rimando del custode azzera i progettisti, anche se il progetto in vigore è quello scritto da lui.
- In più, `agh_app` può portare avanti `design_round` via SQL (il trigger blocca solo il ritorno indietro).
- Gravità **Alta**: è la regola centrale del presidio (chi progetta non approva), sui punti a rischio più alto, e la aggira la stessa persona che dovrebbe esserne vincolata, con passi normali degli altri.
- Correzione suggerita:
  - chi ha salvato il progetto in vigore non approva mai, in nessun giro;
  - oppure il giro nuovo conta solo se il progetto è stato effettivamente risalvato da altri, e con contenuto diverso;
  - in ogni caso il custode che ha progettato resta escluso per tutto il ciclo di vita del punto.
- Non provato: «se il CAIO è anche responsabile il pulsante non compare» (SmartHub è in avviamento e non accetta punti nuovi).
- Test: `[DIFETTO T-190]` in `v22`.

**T-191 — Bassa — revisore disattivato ancora «attivo».**
- Passi:
  1. L'amministratore disattiva Davide, revisore di DP-011-01.
  2. Nel punto l'incarico di Davide resta `active: true`, senza avvisi né sul punto né nella panoramica.
  3. Disattivando Giulia (responsabile di Selezione CV), le attività della sorveglianza di DP-011-02 restano a lei: «In attesa di Giulia Moretti».
- Causa: `recomputeAssignmentsAfterDisable` ricalcola solo le approvazioni della sorveglianza e gli assegnatari delle verifiche.
- Effetto: punto che sembra presidiato da una persona che non può più accedere; percorso fermo su un utente disattivato.
- Test: non automatizzato (serve la sessione dell'amministratore con il secondo fattore; prova in `p66`/`p67`).

### 0.4 Che cosa regge

- Isolamento tra organizzazioni su tutte le rotte nuove (coinvolgimenti, valutazioni, perimetro); il canarino di Beta non compare.
- Separazione SoD-AUD-1/2/3/4 e SoD-OVS-1/2 nei casi diretti.
- Schemi chiusi sui campi nuovi (`hasOtherLinks`, `safeguards`, `recordedBy`, `isLegalBreach`).
- Tabelle in sola aggiunta: valutazioni, coinvolgimenti (solo revoca), piano approvato.
- Nessun 500 e nessuno stallo a 10–20 richieste in parallelo.

### 0.5 Residui e osservazioni (non difetti)

- T-184: quasi-duplicati dei criteri accettati (omoglifi, parole riordinate).
- T-186: ricorrenze senza tetto.
- T-185: il vertice non riceve un'attività per la decisione sul rilievo.
- Trigger del piano approvato: `engagement_id` di una riga si azzera via SQL come `agh_app` (serve l'accesso al database).
- `design_round` portato avanti via SQL come `agh_app` (vedi T-190).
- Disattivazione con il presidio spento: nessun ricalcolo alla riaccensione fino al lavoro giornaliero.
- Riattivazione: non restituisce attività e verifiche annullate (comportamento dichiarato, ma da dire nella pagina).

### 0.6 Numeri dell'ottava riprova

- `v22` + `v23` dopo un seed pulito: **48 passati, 2 falliti** (i due `[DIFETTO T-189]` e `[DIFETTO T-190]`, attesi), 0 saltati.
- Suite nera completa con il modello finto, dopo un seed pulito: **570 passati, 14 saltati, 2 falliti** su 586 (39 file, 711 s). I due falliti sono `[DIFETTO T-189]` e `[DIFETTO T-190]`; tutti i `[T-nnn riprova]` sono verdi. Il numero dello sviluppatore (570 / 14 / 0) torna, più i due test nuovi. Esito in `tests/.sec-env/full-run-r8.txt`.

### 0.7 Non provato

- Finestra di riautenticazione di 5 minuti sulla disattivazione (servirebbe attendere 310 s).
- Pulsante del custode quando il CAIO è anche responsabile (SmartHub non accetta punti nuovi).
- `TEAM_LIMIT`, scadenza dell'accettazione del rischio, avvio vero in produzione per T-182.
- Frontend (un altro agente ci lavora in parallelo).

### 0.8 Test automatici

- `tests/specs/v23-assurance.test.ts`: `[T-183 riprova]` (esito `to_assess`, passo 409, solo il CAIO libero valuta, testo nascosto), `[T-184 riprova]`, `[T-185 riprova]` (Fabio 403, vertice 200), `[T-186 riprova]` (rilievo aperto, `PROOF_REQUIRED`), `[T-187 riprova]`, `[T-188 riprova]`, nuovo `[DIFETTO T-189]` (revoca nel `finally`).
- `tests/specs/v22-oversight.test.ts`: `[T-181 riprova]`, nuovo `[DIFETTO T-190]`.

---

## 0.G Settima tornata (sorv-0.2.2, audit-0.2.0)

### 0.0 Per il proprietario: quanto è sicura oggi

**Sorveglianza umana.** T-180 è corretto e l'ho verificato attaccando.
- Se l'unico CAIO ha progettato un punto A/D, l'approvazione è sua «come custode», ma può solo rimandare alla progettazione: approvare, approvare con condizioni e respingere danno 403.
- Il ricalcolo dell'approvatore lo fa solo il CAIO.
- Un secondo CAIO complice non è una strada realistica: nessuna rotta crea utenti o cambia ruoli, serve il database o la riga di comando.

Restano due difetti bassi:
- **T-181:** dopo il rimando, anche se la progettazione la rifà un'altra persona, l'approvazione torna al custode, che può di nuovo solo rimandare. È un ciclo senza uscita, e la frase della pagina promette una via che non c'è.
- **T-182:** in produzione l'avvio rifiuta solo la scritta esatta `sslmode=disable` verso un host remoto. Un indirizzo remoto senza `sslmode` (per il driver vuol dire in chiaro), `ssl=false`, `sslmode=allow/prefer` e il trucco `?host=` passano.

Chiusi anche i residui della sesta riprova:
- tetto di 5 versioni dei dati mensili, anche in parallelo;
- SoD-7 nel database;
- tetti di blocco e finestra degli errori.

**Verifiche indipendenti (prima verifica).** La base regge:
- isolamento tra organizzazioni, con il canarino assente ovunque;
- presidio spento → 409 senza dati;
- matrice di lettura come da contratto;
- schemi chiusi;
- separazione dei compiti SoD-AUD-1/2/3;
- bozze visibili solo alla squadra;
- decisioni in parallelo serializzate;
- tipi di file riconosciuti dal contenuto;
- tabelle in sola aggiunta.

Ho trovato **sei difetti, tre medi**. Toccano proprio le garanzie che il presidio vende (T-188, sulla non pertinenza decisa due volte in parallelo, è in §0.4):
- **T-183 (Media):** chi dichiara un legame personale o economico con il responsabile risulta comunque «indipendente», e la verifica conta. Inoltre non esiste una rotta per registrare i coinvolgimenti, quindi chi tace entra.
- **T-185 (Media):** il CAIO responsabile dell'impiego verificato accetta il rischio sul rilievo del proprio impiego.
- **T-186 (Media):** con l'esito «ricorrente» il rilievo risulta chiuso nei conti. L'azione nuova è orfana: nessun rilievo da aprire, segno «di legge» perso, nessun verificatore.
- **T-184 (Bassa/Media):** il segno «di legge» dei criteri si toglie riscrivendo gli stessi criteri senza chiave, e dopo il CAIO può accettare il rischio su un obbligo di legge.
- **T-187 (Bassa):** le scritture di una verifica non sono serializzate. Si superano in parallelo la quota di 30 file e il limite di 100 rilievi, e due comunicazioni o due rapporti nello stesso istante danno un errore 500.

**Che cosa resta da fare prima di metterla in rete, in ordine:**
1. Correggere T-183, T-185, T-186 (indipendenza e chiusura dei rilievi: sono le promesse del presidio).
2. Correggere T-184, T-187, T-188, T-181, T-182.
3. Intestazioni HTTP del frontend e nuovo build (§0.E); configurazione di produzione (§0.D).
4. **Penetration test esterno**, con i presidi Sorveglianza e Verifiche nel perimetro.

### 0.1 Stato di ogni difetto

| Difetto | Stato | Dove |
|---|---|---|
| T-154 … T-179 | Chiusi (T-166 con riserva) | §0.F e precedenti |
| T-180 approvazione senza assegnatario | **Chiuso** | §0.2 |
| Residui della sesta riprova: tetto delle versioni, SoD-7 nel database, tetti di blocco | **Chiusi** | §0.2 |
| Residuo: database remoto senza TLS | **In parte** → T-182 | §0.3 |
| T-181 ciclo del custode dopo il rimando | **Aperto (Bassa)** | §0.3 |
| T-182 TLS verso il database, controllo aggirabile | **Aperto (Bassa)** | §0.3 |
| T-183 indipendenza: legami dichiarati ignorati, nessun registro dei coinvolgimenti | **Aperto (Media)** | §0.4 |
| T-184 segno «di legge» dei criteri riciclabile | **Aperto (Bassa/Media)** | §0.4 |
| T-185 il CAIO responsabile accetta il rischio sul proprio impiego | **Aperto (Media)** | §0.4 |
| T-186 «ricorrente» chiude il rilievo e crea un'azione orfana | **Aperto (Media)** | §0.4 |
| T-187 scritture della verifica non serializzate | **Aperto (Bassa)** | §0.4 |
| T-188 non pertinenza: doppio esito in parallelo | **Aperto (Bassa)** | §0.4 |

### 0.2 Riprova della sorveglianza (sorv-0.2.2)

Istanza 3100 con le migrazioni fino a `0021`, seed di base, della sorveglianza e delle verifiche. Prove manuali in `scratchpad` (p40, p41, cfg-probe7) più `v22`.

**T-180 — chiuso.**
- Fabio, unico CAIO, e Marco progettano un punto A sull'impiego 007; Paolo verifica.
- L'approvazione nasce **assegnata a Fabio** con la nota «Manca chi approva… Aggiungi un altro CAIO oppure rimanda alla progettazione».
- Fabio `approve`, `approve_with_conditions`, `reject` → **403 `SEGREGATION_OF_DUTIES`**; `request_integration` → 200. Laura → 403 (non è l'assegnataria).
- `POST /decision-points/:id/recompute-approver`:
  - Laura → 403; Anna di Beta → 409 (presidio spento);
  - un corpo con `assigneeId` → 400;
  - Fabio → 200 `changed:false`.
- **Dopo il cambio di ruoli:** un secondo CAIO non si crea via API (nessuna rotta crea utenti o cambia ruoli). Il caso «CAIO complice» richiede il database o la CLI: non è realistico dall'applicazione.
- Non ho trovato strade per far approvare a un CAIO che ha progettato: ricalcolo, rimando o nuova attività.

**Residui chiusi.**
- *Tetto delle versioni:*
  - in sequenza 5 × 201 e poi **409 `METRICS_VERSION_LIMIT`**;
  - 6 (e 7) in parallelo → al più 5 versioni registrate, gli altri 409;
  - CSV con lo stesso mese ripetuto → nulla importato.
- *SoD-7:*
  - in parallelo, primo e secondo revisore per Sara nello stesso istante → uno 201 e uno 400 `SAME_PERSON_DOUBLE_VALIDATION`;
  - l'`INSERT` diretto con le credenziali applicative → eccezione del trigger;
  - cambiare `user_id` di un incarico → bloccato da `mvp2_oversight_assignment_immutable`.
- *Tetti:* `AUTH_LOCK_MAX_SECONDS` e `AUTH_FAILURE_WINDOW_SECONDS` oltre 86400 → avvio rifiutato in produzione.

### 0.3 Difetti nuovi: sorveglianza e configurazione

#### T-181 — Dopo il rimando del custode l'approvazione torna sempre a lui: ciclo senza uscita (Bassa)

**Riproduzione** (v22 `[DIFETTO T-181]`):
1. Su «Scoring affidabilità clienti» si crea un punto A.
2. Fabio e Marco salvano il progetto.
3. Paolo verifica (o Laura, se assegnataria).
4. L'approvazione va a Fabio custode, che rimanda (`request_integration` → 200).
5. Marco **da solo** rifà il progetto (`PUT /design`), chiude il passo 2; si verifica di nuovo.
6. L'approvazione torna a Fabio con la stessa nota, e Fabio `approve` → **403 `SEGREGATION_OF_DUTIES`**.

Il contributo di Fabio resta sulla stessa versione del progetto, quindi il ciclo si ripete all'infinito. La nota consiglia «rimanda alla progettazione perché la rifaccia un'altra persona», ma non serve a nulla. «Aggiungi un altro CAIO» non si può fare dall'applicazione.

**Correzione suggerita.** Il rimando apre una versione nuova del progetto, con contributori azzerati: chi non ha salvato la versione nuova può approvarla. In alternativa, la nota dice la verità («serve un secondo CAIO: chiedi all'amministratore») e il punto lo mostra tra i blocchi del CAIO.

**Dove:** `oversight/service.ts` (approvatore e contributori per versione).

#### T-182 — TLS verso il database: il controllo di produzione si aggira (Bassa)

`assertSafeStartup` (`config.ts:420-440`) rifiuta solo `sslmode=disable` letterale quando l'host dell'URL è remoto.

**Accettati in produzione** (cfg-probe7):
- `postgres://…@db.example.com/agh`, senza parametri: il driver `pg` si collega **in chiaro**;
- `?ssl=false`;
- `?sslmode=allow` e `?sslmode=prefer`;
- `postgres://…@localhost/agh?host=db.example.com&sslmode=disable`: il parametro `host` vince sull'host dell'URL. Lo stesso trucco aggira anche il controllo delle credenziali di sviluppo verso host remoti.

**Correzione suggerita.**
- In produzione, per host non di loopback, esigere `sslmode=require|verify-ca|verify-full`, o una configurazione `ssl` esplicita.
- Calcolare l'host effettivo considerando `?host=`.

### 0.4 Presidio «Verifiche indipendenti» (audit-0.2.0): difetti nuovi

#### T-183 — Indipendenza: un legame dichiarato non conta; i coinvolgimenti non si registrano (Media)

**Riproduzione** (v23 `[DIFETTO T-183]`):
1. Elena avvia una verifica su «Supporto Clienti» (responsabile Laura) e aggiunge Chiara alla squadra.
2. Chiara dichiara in `otherLinks`: «Sono sposata con la responsabile dell'impiego e ho un interesse economico nel fornitore.» → **200, `outcome: independent`**.
3. Elena chiude il passo → 200. La verifica prosegue e, al rapporto, è **conteggiabile** (`countable: true`).

Il controllo automatico guarda solo i coinvolgimenti noti al sistema (`audit_involvements`, oltre a responsabile, CAIO e approvazioni negli ultimi 24 mesi). Il testo dichiarato non entra in nessuna regola, e non esiste una rotta per registrare un coinvolgimento (solo seed o database). Quindi **V.15 si aggira tacendo**: un consulente che ha progettato il controllo, o un parente, entra se non lo scrive, e anche se lo scrive. In più, il responsabile verificato legge nella vista della verifica e nella storia gli `otherLinks` degli auditor: dati personali che servono solo a chi decide sull'indipendenza.

**Correzione suggerita.**
- Una dichiarazione con legami diversi da «nessuno» → esito «da valutare», con una decisione motivata del CAIO o del board. Senza quella decisione, il passo non si chiude o la verifica non è conteggiabile.
- Una rotta (CAIO o Compliance) per registrare i coinvolgimenti, con storia.
- `otherLinks` visibile solo alla squadra e a chi decide.

#### T-184 — Il segno «di legge» dei criteri si toglie riscrivendo gli stessi criteri (Bassa/Media)

**Riproduzione** (v23 `[DIFETTO T-184]`):
1. Su una verifica di «Supporto Clienti» al passo «Criteri», i criteri C-4 … C-8 sono `legal: true` e non obbligatori.
2. Chi conduce invia `PUT /criteria` con i criteri non di legge (con chiave) e gli stessi testi di C-4 … C-8 **senza chiave** → 200.
3. Nascono C-9 … C-13 con `legal: false`.
4. Un rilievo su C-9 nasce con `isLegalBreach: false`. Nella mia prova manuale (p45–p47) il CAIO poi **accetta il rischio** (200) su quello che era un obbligo di legge. Il controllo `LEGAL_BREACH_NOT_ACCEPTABLE` è aggirato.

Il client non può forzare `legal: true` (400), ma può toglierlo. Lo stesso vale per OV-3 e OV-5 delle verifiche della sorveglianza.

**Correzione suggerita.** I criteri di legge proposti dal server non si tolgono, o si tolgono solo con una motivazione registrata e visibile nel rapporto. Il segno `legal` va derivato dal riferimento normativo, non dalla chiave.

#### T-185 — Il CAIO responsabile dell'impiego verificato accetta il rischio sul proprio rilievo (Media)

**Riproduzione** (v23 `[DIFETTO T-185]`):
1. Verifica su «SmartHub Assist» (impiego 014, responsabile Fabio, che è anche l'unico CAIO).
2. Rilievo «non conformità» su un criterio non di legge, rapporto emesso.
3. Fabio `POST /audit/findings/:id/decision {decision: 'risk_acceptance'}` → **200**: il rilievo diventa `risk_accepted`, firmato da Fabio.

SoD-AUD-3 esclude auditor e squadra, ma non chi risponde dell'impiego verificato quando è anche il CAIO. In una piccola organizzazione è il caso normale. Chi è verificato decide da solo di non correggere, e il rischio accettato toglie il rilievo dagli indicatori. Lo stesso vale per `deciderFor` (responsabile, altrimenti il primo CAIO).

**Correzione suggerita.** L'accettazione del rischio su un impiego di cui il CAIO è responsabile va al board (o a un secondo CAIO). Se non c'è nessuno, 409 con una frase chiara, come `NO_APPROVER` del piano.

#### T-186 — Esito «ricorrente»: rilievo chiuso nei conti, azione nuova orfana (Media)

**Riproduzione** (v23 `[DIFETTO T-186]`, osservazione del seed di VER-2026-001):
1. Marco decide un'azione, carica la prova e dichiara eseguito.
2. Elena verifica con `outcome: recurrent` → 200, `newActionId`.
3. Il rilievo risulta **`closed`**. Negli indicatori I-VER-4 lo conta tra i chiusi nei tempi (1/2) e I-VER-2 resta a 0.
4. L'azione nuova ha `originType: audit_finding`, ma `auditFindingId` è il suo stesso ID: `GET /audit/findings/<nuova>` → **404**.
5. Sull'azione nuova:
   - `isLegalBreach` non è copiato e il verificatore è vuoto;
   - `POST /actions/<nuova>/accept-risk` → `DECIDE_FROM_FINDING`, ma non c'è un rilievo da cui decidere.

Un problema ricorrente sparisce dai conti del presidio e la sua correzione esce dalle regole dei rilievi (verifica solo dell'auditor, divieto di accettare il rischio sugli obblighi di legge).

**Correzione suggerita.** Con «ricorrente» il rilievo resta aperto, o rinasce come rilievo ricorrente collegato all'originale. L'azione nuova punta al rilievo e ne eredita il segno «di legge» e il verificatore auditor. Negli indicatori «ricorrente» non conta come chiusura.

**Dove:** `actions/service.ts` (`verifyAction`, ramo `recurrent`) e `assurance/view.ts` (stato del rilievo).

#### T-187 — Scritture della stessa verifica non serializzate (Bassa)

**Riproduzione** (v23 `[DIFETTO T-187]` e p46/p50):
- *Quota:* Davide, in squadra, carica 26 file in fila e poi 6 in parallelo → **32 file** nelle 24 ore (limite 30). La sorveglianza, per lo stesso controllo, non ha questa corsa.
- *Rilievi:* a 99 rilievi, 4 in parallelo → **103** (limite 100).
- *Comunicazione dei criteri:* due `POST /criteria/communicate` nello stesso istante → 200 e **500 `INTERNAL_ERROR`**. Lo stesso per due `POST /report`.

Il limite sequenziale regge (`REQUEST_LIMIT` 50 → 409, `FINDING_LIMIT` 100 → 409). Manca un blocco sulla riga della verifica (`SELECT … FOR UPDATE`) all'inizio delle scritture. Il 500 non espone dettagli.

**Correzione suggerita.** `FOR UPDATE` sulla verifica in caricamenti, rilievi, comunicazione e rapporto; conflitti → 409.

#### T-188 — Non pertinenza: due esiti in parallelo passano entrambi (Bassa)

**Riproduzione** (v23 `[DIFETTO T-188]`; trovata nell'ultima esecuzione):
1. Laura propone la non pertinenza di un'osservazione → 202.
2. Elena invia nello stesso istante `POST /audit/findings/:id/pertinence {accept:false}` e `{accept:true}` → **200 e 200**.

Nel registro restano tutti e due gli esiti, nello stesso millisecondo:
- `finding.not_pertinent_rejected` («serve un'altra decisione»);
- `finding.not_pertinent_accepted` («il rilievo si chiude»).

Lo stato finale è quello dell'ultima scrittura: azione `not_pertinent`, `pertinence.outcome = confirmed`. Riprodotto su due rilievi (AZ-2026-0011 e AZ-2026-0015). Nella suite completa la stessa prova era passata (200 + 409): la corsa non è deterministica.

**Impatto.** La storia della verifica è contraddittoria e il rilievo può chiudersi come non pertinente anche se nel registro c'è il rifiuto. Serve la stessa persona (l'auditor) con due richieste nello stesso istante: per sbaglio (doppio clic) o di proposito.

**Correzione suggerita.** Il controllo di stato di `reviewPertinence` (`pertinence.outcome === null`) va fatto dopo un `SELECT … FOR UPDATE` sul rilievo o sull'azione, come già fa `decideFinding`.

### 0.5 Verifiche indipendenti: che cosa regge

- **Isolamento.**
  - Piano di Beta identico all'inesistente (404 con lo stesso testo).
  - Impieghi e persone di Beta nei corpi → 400 sul campo.
  - Canarino «CANARY-BETA-91d2» assente da panoramica, piani, dashboard, attività, azioni, registro e scheda dell'impiego.
  - Beta con il presidio spento → **409 `MODULE_INACTIVE`** senza dati, anche con ID di Alfa.
  - L'attivazione chiede una seconda conferma (202 `pendingChange`; chi chiede non conferma; ritiro).
- **Matrice di lettura** (v23): coincide con il contratto.
  - Board: panoramica e piani sì; verifiche e rilievi 403.
  - HR e Procurement: 403 (rilievo 404).
  - I responsabili vedono solo i propri impieghi: altrui = inesistente.
- **Schemi chiusi** (400 con `details.field`):
  - campi calcolati delle righe del piano;
  - `outcome` e `autoCheck` della dichiarazione;
  - `isLegalBreach` del rilievo e della decisione;
  - `reportIssuedAt`;
  - `role` della squadra.
- **SoD-AUD-1.**
  - Responsabile e CAIO in squadra o come lead → 403 `INDEPENDENCE_CONFLICT`, e il tentativo bloccato resta nella storia.
  - Board, Beta e lead → 400.
  - Due aggiunte in parallelo → una.
- **SoD-AUD-2.**
  - La proponente non approva il piano e il CAIO non si sostituisce al board (403).
  - `approve_with_conditions` senza condizioni → 400.
  - Con `request_integration` il piano torna in preparazione con una nuova attività di proposta, e la vecchia approvazione → 409.
  - Proposte doppie e `restrict_scope` + `approve` in parallelo → una sola (409).
  - Dopo l'approvazione righe e risorse → 403.
  - `caio_reduced_independence` e `NO_APPROVER` (409) funzionano: provati disattivando Roberto nel database, poi ripristinato.
- **Verifica da una riga del piano.**
  - Due avvii in parallelo → 201 + 409; poi `ENGAGEMENT_EXISTS`.
  - Origine `plan`, anno 2027.
- **SoD-AUD-3.**
  - Auditor, squadra, board, HR e Procurement non decidono (403/404).
  - L'accettazione del rischio spetta solo al CAIO (Laura → 403):
    - data da domani a 12 mesi;
    - motivazione di almeno 30 caratteri;
    - mai sugli obblighi di legge (409 `LEGAL_BREACH_NOT_ACCEPTABLE`).
  - Rischio e azione in parallelo → una sola decisione.
- **Non pertinenza.**
  - Richiede una motivazione lunga.
  - La valuta solo l'auditor che ha aperto il rilievo: chi l'ha proposta, CAIO e squadra → 403.
  - Non si completa dalle attività (`COMPLETE_FROM_OBJECT`).
  - Due esiti in parallelo: a volte uno solo, a volte entrambi (T-188).
  - Durante la valutazione nessuna decisione (409).
- **Bozze.**
  - Invisibili fuori dalla squadra (404, board 403), anche nel registro dell'impiego.
  - Ritiro solo dalla squadra.
  - Rapporto solo da chi conduce.
- **Azioni dei rilievi.**
  - Responsabile né auditor né board.
  - Scadenza entro il grado.
  - `verifierId` nel corpo → 400.
  - Due decisioni in parallelo → una.
  - Il rischio dal registro azioni → `DECIDE_FROM_FINDING`.
  - Verifica solo dell'auditor: CAIO, Compliance ed esecutore → 403.
- **Sorveglianza.**
  - Con «effettivo» su VER-2026-002 arriva l'effettività a DP-011-01.
  - Con «non effettivo» (prova manuale p49) il punto va in riesame.
  - La provenienza resta `self_declared` finché non sono verificati tutti i punti, come da contratto.
  - Elena non verifica la propria verifica anticipata (403).
  - Giudizio su una verifica ordinaria → 400.
- **Documenti.**
  - EXE travestito, HTML (anche come .txt), SVG e file vuoto → 415.
  - `../../../etc/passwd.txt` salvato come `passwd.txt`.
  - Richiesta di un'altra verifica → 400.
  - Chi non è in squadra e il responsabile senza richiesta aperta → 403.
  - `REQUEST_LIMIT` (50) e `FINDING_LIMIT` (100) in sequenza.
- **Sessione vera di Laura:** decisione, caricamento, risorse del piano e cambio del presidio senza token o con Origin estranea → 403 `CSRF_INVALID`.
- **Lavori pianificati:** l'escalation dei rilievi scaduti è idempotente (un solo `finding.decision_overdue`).
- **Registri:** HR, Procurement e Sara non vedono voci del presidio fuori dalle verifiche in cui sono in squadra; `GET /audit-trail` → 403 a HR e Procurement.
- **Database:** `DELETE` negato sulle tabelle del presidio; i trigger bloccano:
  - la modifica dei criteri dopo la comunicazione;
  - la modifica dei campi della verifica dopo il rapporto;
  - la modifica dei rilievi emessi.

### 0.6 Osservazioni (non difetti)

- `/users/:id/disable` imposta solo `auth_accounts.disabled_at`, non `users.active`. L'approvatore del piano può essere un account disattivato e l'attività resta ferma: per i piani non c'è un ricalcolo. Il problema è di tutta la piattaforma.
- `currentPlan` è il piano dell'anno più alto: un piano 2028 appena generato sostituisce il 2027 negli indicatori.
- Con `planItemId` il corpo accetta anche `systemId` e lo ignora (meglio 400).
- Il board distingue un ID esistente (403) da uno inesistente (404), come da contratto.
- Le decisioni del piano approvato e l'ordine adottato delle righe non sono protetti da trigger. Le credenziali applicative li cambiano via SQL: rischio strutturale, come per `auth_*`.
- Con il presidio spento le azioni dei rilievi proseguono dal registro azioni (dichiarazione, verifica).
- Su un rilievo già deciso l'auditor riceve 409 (stato) e non 403 (ruolo): lo stato si controlla prima del ruolo. Non apre nulla.
- Il lead in conflitto riceve 403 `INDEPENDENCE_CONFLICT` anche se non è auditor (Paolo): il controllo dei conflitti precede quello del ruolo. È un'informazione minima.

### 0.7 Numeri della settima tornata

| Esecuzione | Configurazione | Risultato |
|---|---|---|
| `v22` + `v23`, primo giro | seed nuovo (base, sorveglianza, verifiche), migrazioni fino a 0021 | 48 test: 40 superati, 8 falliti. Falliti: i `[DIFETTO …]` attesi più la prova dei registri, poi corretta (Davide vedeva legittimamente la propria verifica) |
| Suite completa (una volta) | seed nuovo, `AGH_ALLOW_DESTRUCTIVE=1`, `AGH_FAKE_MODEL_URL` (modello finto su 3199) | **39 file, 584 test: 562 superati, 8 falliti, 14 saltati** (669 s). Falliti: 6 `[DIFETTO]` attesi (T-181, T-183, T-184, T-185, T-186, T-187) e 2 prove di `v23` che dipendevano dall'ordine casuale (piano già approvato → 403 prima dello schema; osservazione già decisa → 409 prima del ruolo), poi rese indipendenti dall'ordine. **Nessuna regressione su v1–v22** |
| `v22` + `v23`, dopo le correzioni delle prove | seed nuovo | **48 test: 40 superati, 7 falliti, 1 saltato.** Falliti: T-181, T-183 … T-187 e la prova della non pertinenza, dove i due esiti in parallelo sono passati entrambi. È diventata **T-188**: nella suite completa era passata, la corsa non è deterministica |

**Sui test saltati (53 dello sviluppatore contro i miei 14).**
- I miei 14 sono prove che si saltano da sole: dati del seed già consumati, sessione vera non disponibile, condizioni dei giri precedenti.
- Le prove del Wizard con il modello (`v11`–`v16`) chiamano `needFake(skip)` in **38 test**: senza `AGH_FAKE_MODEL_URL` si saltano.
- 14 + 38 = 52; il 53° è con ogni probabilità una prova di `audit-trail` o `navigator-proposals` legata a `AGH_ALLOW_DESTRUCTIVE`, o al seed.
- Quasi certamente lo sviluppatore ha eseguito la suite **senza il modello finto**: quei 38 test (Wizard con il modello, oscuramento, citazioni) nel suo conteggio non sono stati provati.
- Con il modello finto e `AGH_ALLOW_DESTRUCTIVE=1` girano tutti.

### 0.8 Non provato

- Scadenza dell'accettazione del rischio nel lavoro pianificato: la data viene da `REFERENCE_DATE`, che non ho spostato.
- `TEAM_LIMIT`: con il seed non ci sono abbastanza persone indipendenti.
- Quota per organizzazione (5000 file), 413 sui file grandi, `NO_REVIEWER` dal vivo (servirebbe disattivare l'unico auditor).
- Controlli della configurazione (T-182 e tetti) provati solo con lo script, non con un avvio vero.
- Frontend del presidio nel browser.

### 0.9 Test automatici

- **`tests/specs/v23-assurance.test.ts`**, 21 test:
  - isolamento e canarino;
  - Beta spento e attivazione;
  - matrice di lettura, scritture negate, schemi chiusi;
  - percorso del piano;
  - squadra e conflitti;
  - bozze, SoD-AUD-3 e rischio, non pertinenza;
  - azioni dei rilievi;
  - documenti e limiti;
  - effettività;
  - CSRF e registri;
  - `[DIFETTO T-183]` … `[DIFETTO T-188]`.
- **`v22`:**
  - `[T-180 riprova]`, `[DIFETTO T-181]`;
  - tetto delle versioni in parallelo;
  - SoD-7 in parallelo.

---

## 0.F Sesta riprova (sorv-0.2.1)

### 0.0 Per il proprietario: quanto è sicura oggi

**I sei difetti della quinta tornata sono corretti, e l'ho verificato attaccando, non leggendo il rapporto dello sviluppatore.**
- **T-174:** chi ha salvato il progetto non verifica né approva, anche se dopo di lui lo risalva un altro.
- **T-175:** un incarico chiuso non si riapre.
- **T-176:** i dati mensili più vecchi di 24 mesi sono rifiutati.
- **T-177:** un CSV con righe ripetute non importa nulla.
- **T-178:** il registro dell'impiego non mostra più la storia dei punti a chi non li vede.
- **T-179:** in produzione l'avvio rifiuta i valori deboli.
- **Osservazioni:** anche le tre osservazioni sono risolte (attivazione con seconda conferma, conferma dell'identità sulla policy interna, quota dei documenti).

**Difetto nuovo, basso: T-180.** Se nessuno può approvare un controllo (per esempio l'unico CAIO ha contribuito a progettare un punto di categoria A), l'attività di approvazione resta senza assegnatario e **il punto si blocca per sempre**:
- nessuno può decidere, nemmeno per rimandarlo alla progettazione;
- non esiste un modo per riassegnare l'attività;
- al CAIO la pagina dice «Non devi fare nulla per ora».

Non apre una falla, ma in una piccola organizzazione è il caso normale.

**Che cosa resta da fare prima di metterla in rete, in ordine:**
1. Correggere T-180.
2. Pubblicare il frontend con le intestazioni HTTP e un build nuovo (§0.E, «Riprova di T-173 e T-164»).
3. Configurazione di produzione come in §0.D.
4. **Penetration test esterno**, con il presidio Sorveglianza e la saturazione del rallentamento per indirizzo nel perimetro.

### 0.1 Stato di ogni difetto

| Difetto | Stato finale | Ultima verifica |
|---|---|---|
| T-154 … T-173 | Chiusi (T-166 con riserva) | Suite completa verde su v18–v21. |
| T-174 SoD su tutti i progettisti | **Chiuso** | §0.2. |
| T-175 incarichi | **Chiuso** | §0.2. Residuo: SoD-7 non è nel database (§0.4). |
| T-176 periodi | **Chiuso** | §0.2. |
| T-177 CSV ripetuti | **Chiuso** | §0.2. Residuo: un file per volta, versioni senza tetto (§0.4). |
| T-178 registri | **Chiuso** | §0.2. |
| T-179 configurazione | **Chiuso** | §0.2. Residui: §0.4. |
| T-180 approvazione senza assegnatario | **Aperto (Bassa)** | §0.3. |

### 0.2 Riprova, difetto per difetto

Istanza 3100 con migrazione `0019`, seed di base e della sorveglianza. Sono le prove manuali in `scratchpad` (p30–p36, cfg-probe6) più `v22`.

**T-174 — chiuso.**
- *Caso a* (impiego 007, categoria A):
  - Fabio, Laura e Marco salvano il progetto.
  - Per Laura `canAssess` è falso e la sua verifica dà **403 `SEGREGATION_OF_DUTIES`**. Verifica Paolo.
  - L'approvazione non va a Fabio (unico CAIO, progettista): resta senza assegnatario, vedi T-180.
- *Caso b* (categoria B):
  - Paolo e poi Laura salvano la verifica; nessuno dei due approva (solo l'assegnatario Fabio decide; Laura e Paolo → 403).
  - Fabio rimanda alla progettazione e Marco risalva.
  - Al secondo giro Laura verifica di nuovo e Fabio approva, correttamente: i contributori si sommano nella stessa versione.
- *Database:* `oversight_contributions` è in sola aggiunta; con le credenziali applicative `DELETE` → «permission denied».
- **Rischi segnalati dallo sviluppatore, valutati:**
  - *Nuova versione dopo l'approvazione.* Oggi non c'è una rotta che riporti un punto approvato in progettazione (`PUT /design` e `PATCH` → 409 `POINT_LOCKED`), quindi non è sfruttabile. Se arriverà, i contributori della versione nuova ripartono da zero mentre il progetto resta quello di prima: va deciso se chi ha progettato la versione precedente può approvare la nuova senza modifiche.
  - *Cambio del responsabile.* Il precedente torna libero solo se non ha salvato il progetto né chiuso il passo 2 (anche chiudere il passo 2 fa contributo). Ha deciso solo la categoria. Accettabile.
  - *Organizzazione con un solo CAIO.* È T-180.
  - *«Compliance non approva A/D».* Dall'API non si raggiunge: per A/D l'approvatore è il CAIO o nessuno, e decide solo l'assegnatario. Il controllo resta in `approvalPrecheck`. Manca un test dedicato, ma non c'è una strada per arrivarci.
  - *Contributi da altre rotte.* `PATCH` del punto (passo 1), incarichi, dati mensili e CSV non sono progettazione secondo S.0 e non entrano tra i contributori. È coerente con il contratto. Nota: chi sceglie i revisori può poi verificarne la competenza; da valutare se assegnare i revisori debba contare come progettare.

**T-175 — chiuso.**
- Codici: fine nel passato → 400 `field: validUntil`; fine fissata a una data futura → 200; allungamento → 400 `ASSIGNMENT_END_NOT_EXTENDABLE`; chiusura a oggi → 200; riapertura (anche alla stessa data) → 400 `ASSIGNMENT_CLOSED`; `validUntil: null` → 400.
- Un nuovo incarico con fine nel passato → 400.
- Paolo secondo revisore con un incarico che inizia nel 2027, mentre è primo oggi → 400 SoD-7.
- Incarico di Beta → 404.
- Database: `UPDATE … valid_until = '2099-12-31'` su un incarico chiuso → eccezione del trigger, anche con le credenziali applicative.

**T-176 — chiuso.**
- `0001-01`, `1999-01`, `2024-10` → 400 `field: period`; `2024-11` (24 mesi chiusi) → 201.
- Nel CSV gli stessi mesi sono rifiutati riga per riga.
- Il limite «non prima dell'entrata in esercizio» usa `ai_systems.activation_date`. Negli impieghi del seed è vuoto, quindi l'ho solo letto nel codice. (Lo sviluppatore lo chiama «attivazione del presidio»; il codice e il contratto parlano di entrata in esercizio dell'impiego.)

**T-177 — chiuso.**
- 30 righe uguali → 200, `imported: 0`, 30 motivi.
- Stesso punto con maiuscole o spazi diversi → `imported: 0`; due mesi diversi → 2.
- Un duplicato insieme a una riga non valida → nulla importato. Nei motivi solo numeri di riga.
- Ho adeguato la prova «allarmi a raffica» di `v22`: 10 mesi diversi in allarme → `imported: 10`, una sola attività d'allarme e una sola verifica anticipata. La scelta dello sviluppatore è coerente.

**T-178 — chiuso.**
- Registro dell'impiego 011: Procurement, Sara, Board e Marco vedono 39 voci contro le 55 del CAIO, **nessun riferimento al presidio**. Lo stesso a pagine da 3 voci fino in fondo: `nextBefore` arriva alla fine anche con pagine vuote.
- HR vede solo le voci del punto dove è revisore.
- Le azioni nate dal presidio (`AZ-2026-0005/6`) → 404 a chi non le vede.
- `GET /audit-trail` → 403 a tutti salvo CAIO e auditor.
- Sugli impieghi 007 e 012 il risultato è coerente con gli incarichi.
- Dashboard: nel portafoglio di 011 c'è solo la nota dell'incidente, nulla del presidio. Il riquadro `oversight` aggregato resta per Board e responsabili come da S.7: non lo considero una fuga.
- Anche le voci `task.*` e `decision.*` delle attività del presidio (scadenze, rinvii) sono filtrate.

**T-179 — chiuso.**
- Rifiutati in produzione:
  - `AUTH_MFA_REQUIRED_ROLES` vuoto o solo `board`;
  - scadenze: reimpostazione 1 anno, invito 10 anni, sfida 30 giorni;
  - `AUTH_PUBLIC_BASE_URL` in http (anche `127.0.0.1.nip.io`) o `javascript:`;
  - `CORS_ORIGINS=*`, `AUTH_TRUSTED_ORIGINS` in http;
  - limiti: `RATE_LIMIT_MAX` 1e9, upload 10 GB, conservazione 0;
  - `LOG_LEVEL=debug`, `REFERENCE_DATE`;
  - credenziali di sviluppo verso un database remoto.
- Combinazioni ancora accettate: §0.4.

**Osservazioni della quinta tornata — risolte.**
- *Attivazione* (Beta):
  - `PATCH /modules/oversight {active:true}` → **202** con `pendingChange`, il presidio resta spento (409);
  - chi chiede non conferma (403); il CAIO di Alfa → 404;
  - Marta conferma → attivo; lo spegnimento richiede la stessa conferma;
  - chiedere di nuovo lo stato corrente ritira la richiesta.
- *Conferma dell'identità* (sessione vera di Laura, password + TOTP):
  - `PUT /settings/oversight/internal-policy` subito → 200;
  - dopo 310 s → **403 `REAUTH_REQUIRED`**, anche aggiungendo `X-Demo-User` (vince la sessione);
  - dopo `POST /auth/reauthenticate` → 200.
  - In modalità dimostrativa, senza sessione, il controllo non si applica, come dichiarato.
- *Lettura della policy:* CAIO, Compliance, Security e Auditor → 200 e blocco in `GET /oversight`; responsabile e Board → 403 e blocco `null`; HR e Procurement → 403; Beta spento → 409. Scrittura: solo CAIO e Compliance (Security e Auditor → 403).
- *Quota:*
  - 31 caricamenti in fila → 30 × 201 e poi **429 `UPLOAD_QUOTA_EXCEEDED`**;
  - al limite, 28 in fila e poi 6 in parallelo → esattamente 2 ammessi, nessuna corsa;
  - un'altra persona non è bloccata; un file rifiutato (415) non conta.
  - La finestra di 24 ore che scorre non l'ho provata: servirebbe spostare l'orologio.

### 0.3 Difetto nuovo

#### T-180 — Approvazione senza assegnatario: il punto resta bloccato per sempre (Bassa)

**Riproduzione** (organizzazione con un solo CAIO: Alfa):
1. Su «Scoring affidabilità clienti» Marco crea un punto con effetti giuridici e decisione automatica, conferma la categoria **A** e chiude il passo 1.
2. Fabio (unico CAIO), poi Marco, salvano il progetto. Marco assegna il revisore e chiude il passo 2.
3. Paolo verifica le quattro condizioni e chiude il passo 3.
4. L'attività `oversight_approval` nasce con `assignee_id = NULL` e la nota «Nessuna persona ammessa disponibile…». La regola è giusta: per A/D approva solo il CAIO, e il CAIO ha progettato.
5. `POST /tasks/:id/decision` (anche `request_integration`) da Fabio, Laura, Paolo, Marco o Elena → **403 «Solo l'assegnatario può decidere»**.
   - Non esiste una rotta per riassegnare.
   - L'attività non compare tra le «da fare» di nessuno.
   - Il prossimo passo mostrato al CAIO dice «In definizione… Non devi fare nulla per ora».
   - L'approvatore si sceglie solo all'apertura del passo, quindi aggiungere un secondo CAIO dopo non cambia nulla.

**Impatto.** Il punto resta «in approvazione» senza uscita (né rimando né rifiuto). L'impiego non conta mai come «operante» e la componente dello score resta bassa. Per sbloccare serve il database. Non è una falla di riservatezza né di integrità, ma la separazione dei compiti corretta in T-174 produce, nel caso più comune delle piccole organizzazioni, un blocco senza spiegazione utile.

**Correzione suggerita.**
- Permettere al CAIO, anche se escluso, la sola azione `request_integration` (rimando alla progettazione) sull'approvazione senza assegnatario, oppure una «nuova scelta dell'approvatore» quando cambiano le persone (nuovo CAIO o nuovo Compliance per B/C), con gli stessi controlli SoD.
- Mostrare il blocco tra le cose da fare del CAIO, con la causa («serve un approvatore che non abbia progettato: aggiungi una persona o rimanda alla progettazione»).

**Dove:** `oversight/service.ts:282-305` (`startStep` approvazione) e `workflow/engine.ts:1225`. **Test:** `[DIFETTO T-180]`.

### 0.4 Residui e osservazioni (non difetti)

- **SoD-7 non è nel database.** Lo sviluppatore dichiara che è «ricontrollata anche nel trigger DB». Il trigger di `0019` blocca solo riapertura e allungamento. Con le credenziali applicative un `INSERT` dello stesso Paolo come secondo revisore, mentre è primo, riesce (provato e annullato). Serve accesso al database: rischio strutturale, come per `auth_*`.
- **CSV in più file.** Lo stesso punto e mese caricato in file separati crea una versione per file (5 file → dalla versione 1 alla 7). Non c'è un tetto oltre il limite globale delle richieste. Basso.
- **Pagine «bucate» del registro.** Una pagina con meno voci del limite rivela quante voci nascoste ci sono e in che intervallo. È un'informazione minima (non dice cosa), accettabile.
- **Configurazione** (accettata in produzione, da valutare):
  - `AUTH_LOCK_MAX_SECONDS` e `AUTH_FAILURE_WINDOW_SECONDS` senza tetto: un blocco massimo di 100 anni è accettato e amplifica il blocco degli account da parte di un attaccante;
  - `DATABASE_URL` verso un host remoto con `sslmode=disable` o con il superutente `postgres`;
  - `http://localhost` come `AUTH_PUBLIC_BASE_URL` e `CORS_ORIGINS` in produzione (eccezione del loopback, voluta);
  - la modalità dimostrativa con la frase di consenso e `HOST=0.0.0.0` (voluta).
- **Chi sceglie i revisori ne verifica la competenza**: vedi T-174, «Contributi da altre rotte».

### 0.5 Numeri della sesta riprova

| Esecuzione | Configurazione | Risultato |
|---|---|---|
| `v22` da solo | seed di base + seed della sorveglianza, migrazione 0019 | **24 test: 23 superati, 1 fallito** (`[DIFETTO T-180]`, atteso) |
| Suite completa (una volta) | come sopra, `AGH_ALLOW_DESTRUCTIVE=1`, modello finto | **38 file, 560 test: 544 superati, 2 falliti, 14 saltati** (683 s). Falliti: `[DIFETTO T-180]` (atteso) e `[T-178 riprova]` per un falso positivo della prova. Dopo gli altri file il registro di 011 contiene voci `person_role.created` («Operatore di sorveglianza», ruolo delle persone con `oversight` nel nome), che la mia espressione contava. Non sono voci del presidio. Espressione corretta, `v22` rieseguito da solo su seed nuovo: 24 test, 23 superati, 1 fallito (T-180). Nessuna regressione su v1–v21 |

### 0.6 Non provato

- Finestra di 24 ore della quota (reset) e quota per organizzazione (5000 file o 5 GiB).
- Limite dei dati mensili sull'entrata in esercizio dell'impiego (nessun impiego del seed ha la data).
- Lavoro mensile dei promemoria eseguito davvero.
- Frontend nel browser; intestazioni del proxy dal vivo.
- Saturazione del rallentamento per indirizzo.

### 0.7 Test automatici

`tests/specs/v22-oversight.test.ts`, 24 test:
- `[T-174 riprova]`, `[DIFETTO T-180]` (stesso percorso, eseguito una volta: le prove girano in ordine casuale), `[T-175 riprova]`, `[T-176 riprova]`, `[T-177 riprova]`, `[T-178 riprova]` (anche a pagine da 3 voci), `[T-179 riprova]`;
- prova degli allarmi adeguata a T-177;
- tre prove nuove: attivazione con seconda approvazione e ritiro, lettura e scrittura della policy interna per ruolo, quota dei documenti.

---

## 0.E Quinta tornata (sorv-0.2.0, T-173, T-164)

### 0.0 Per il proprietario: quanto è sicura oggi

**L'accesso è a posto: nessun difetto aperto da T-154 a T-173. Il nuovo presidio «Sorveglianza umana» regge sull'essenziale (le organizzazioni restano separate, i ruoli sono rispettati sulle sue rotte, CSRF e sessione vera funzionano, i dati personali non entrano nei file), ma ha due difetti medi da correggere prima di usarlo con dati veri.**

- **T-174 (Media).** La separazione dei compiti guarda solo all'**ultima** persona che ha salvato il progetto del controllo. Se il responsabile dell'impiego risalva il progetto, chi l'aveva scritto può poi verificarlo (Compliance) o approvarlo (CAIO, anche per la categoria A). L'ho fatto davvero: Fabio ha approvato un controllo che aveva progettato lui.
- **T-178 (Media).** Il registro dell'impiego (`GET /systems/:id/audit-trail`, già esistente) mostra tutta la storia dei punti decisionali anche a chi il presidio la nega: Procurement, HR non incaricato, responsabili di altri impieghi. Per «Selezione CV» significa nomi dei revisori, allarmi, motivazioni di approvazione.
- Quattro difetti bassi: **T-175** (si può rendere la stessa persona primo e secondo revisore riaprendo un incarico chiuso), **T-176** (dati mensili per l'anno 1 o il 1999), **T-177** (un CSV con 500 righe uguali crea 500 versioni dello stesso mese in una richiesta da ~9,5 s), **T-179** (in produzione ancora accettati: nessun ruolo con secondo fattore obbligatorio, collegamenti di reimpostazione validi un anno, indirizzo pubblico in http).

**Che cosa resta da fare prima di metterla in rete, in ordine:**
1. Correggere T-174 e T-178 (sorveglianza), poi T-175…T-177 e T-179.
2. Pubblicare il frontend con le intestazioni HTTP di `frontend/README.md` (vedi §0.2: l'esempio nginx perde le intestazioni sotto `/assets/`) e rifare il build (`frontend/dist/index.html` è vecchio e contiene ancora Google Fonts).
3. Configurazione di produzione come in §0.D.0 punto 3.
4. **Penetration test esterno**, con la saturazione del rallentamento per indirizzo e il presidio Sorveglianza nel perimetro.

### 0.1 Stato di ogni difetto

| Difetto | Stato finale | Ultima verifica |
|---|---|---|
| T-154 … T-163 | **Chiusi** | Quinta tornata: suite completa (v18–v21) verde. |
| T-164 intestazioni | **Chiuso** (API e codice del frontend) | `frontend/index.html`: CSP nel `<meta>` con sole risorse `'self'`, nessuno script inline; nessun riferimento a Google Fonts nei sorgenti (caratteri in `src/assets/fonts/`). Intestazioni HTTP descritte in `frontend/README.md`. Restano a carico del rilascio: §0.2. |
| T-165, T-167 … T-173 | **Chiusi** | T-173: §0.2. |
| T-166 saturazione del rallentamento | **Chiuso con riserva** | Saturazione completa mai misurata; ora la coda va da 16 a 1000 posti in produzione. |
| T-174 SoD sull'ultimo progettista | **Aperto (Media)** | §0.3. |
| T-175 SoD-7 con incarico riaperto | **Aperto (Bassa)** | §0.3. |
| T-176 periodi assurdi | **Aperto (Bassa)** | §0.3. |
| T-177 CSV con righe ripetute | **Aperto (Bassa)** | §0.3. |
| T-178 registro dell'impiego | **Aperto (Media)** | §0.3. |
| T-179 parametri senza limiti | **Aperto (Bassa)** | §0.3. |

### 0.2 Riprova di T-173 e T-164

**T-173 — chiuso.** `PROD_LIMITS` in `config.ts`; con `NODE_ENV=production` (configurazione caricata senza server):
- rifiutati: coda 1, 15 e 1001; attesa 4999 e 60001 ms; recupero password 21; inattività 28801 s; durata assoluta 86401 s; Argon2 8 KiB × 1, 7168 × 4 (sotto 35840), 19456 × 1, 11 passi, 2 GiB, parallelismo 0 e 17;
- accettati: valori predefiniti, coda 16, Argon2 7168 × 5.
- Cercando altri parametri senza limiti ne restano alcuni: T-179.

**T-164 (frontend) — chiuso lato codice.** Valutato dal codice, senza browser:
- `frontend/index.html`: `<meta http-equiv="Content-Security-Policy">` con `default-src 'self'; script-src 'self'`, `object-src 'none'`, `base-uri 'none'`, nessuna origine esterna; gli stili inline ammessi solo come elementi `<style>` (servono al server di sviluppo), `style-src-attr 'none'`.
- Nessun `fonts.googleapis` / `fonts.gstatic` in `src/`, `index.html`, `vite.config.ts`.
- `frontend/README.md`: CSP completa con `frame-ancestors 'none'`, HSTS, `nosniff`, `Referrer-Policy`, `Permissions-Policy`, `X-Frame-Options`, COOP; esempi nginx e Caddy.
- **Da sistemare al rilascio (non difetti del codice):**
  - nell'esempio nginx, `location /assets/` ha propri `add_header`: per la regola di nginx **non eredita** quelli del `server`, quindi i file sotto `/assets/` escono senza CSP, HSTS ecc. Il commento lo dice, l'esempio no. Poco grave (la CSP conta sui documenti HTML), ma va corretto l'esempio;
  - `frontend/dist/index.html` è un build vecchio che carica ancora Google Fonts: rifare il build prima di pubblicare;
  - la CSP di produzione (`style-src 'self'`, senza stili inline) va provata nel browser: una libreria che inserisce `<style>` a runtime smetterebbe di funzionare (rischio di funzionamento, non di sicurezza).

### 0.3 Presidio «Sorveglianza umana»: difetti nuovi

Istanza 3100 con il seed di base e `npm run db:seed:oversight`; contratto sorv-0.2.0; codice letto: `routes/oversight.ts`, `oversight/{data,service,rules,hooks,view}.ts`, `workflow/conditions/oversight.ts`, agganci in `engine.ts`, `tasks.ts`, `deadlines.ts`.

#### T-174 — Separazione dei compiti solo sull'ultimo progettista (Media)

**Riproduzione** (impiego «Scoring affidabilità clienti», responsabile Marco):
1. Fabio (CAIO) crea un punto con effetti giuridici e decisione automatica → proposta **A**; Marco conferma la categoria e completa il passo 1.
2. `PUT /decision-points/:id/design` salvato da **Fabio**, poi da **Laura** (Compliance), poi da **Marco** con lo stesso contenuto → `designerId` = Marco.
3. Marco assegna il revisore e completa il passo 2. Il verificatore scelto dal server è Laura.
4. `PUT /decision-points/:id/assessment` da **Laura** → **200** (SoD-OVS-1 non scatta: lei ha progettato).
5. L'approvazione va a Fabio; `POST /tasks/:id/decision {approve}` da **Fabio** → **200**. Il punto risulta «approvato da Fabio Scialanga»; nella storia ci sono le tre voci `oversight.design_saved` (Fabio, Laura, Marco).

**Impatto.** SoD-OVS-1 e SoD-OVS-2 (e il gate `segregation_approve`) confrontano solo `designerId`, che è l'ultimo che ha salvato. Basta che il responsabile risalvi il progetto (anche senza cambiare nulla, per esempio rivedendolo) perché chi l'ha davvero progettato lo verifichi o lo approvi, anche per la categoria A. Lo stesso vale per il verificatore: SoD-OVS-2 guarda solo l'**ultima** valutazione, quindi chi ha verificato una prima volta può approvare se un altro ha salvato una valutazione dopo di lui.

**Gravità: Media.**

**Correzione.** Considerare progettisti tutti quelli che hanno salvato il progetto nella versione corrente del punto (dal registro `oversight.design_saved` o da una tabella dei contributi), e verificatori tutti quelli che hanno salvato una valutazione; escluderli tutti in `pickAssessor`, `pickApprover`, `saveAssessment`, `approvalPrecheck` e nei gate `segregation_*`.

**Dove:** `oversight/service.ts:417-444` (`designerId: ctx.actor.userId`), `519-523`, `818-834`; `workflow/conditions/oversight.ts:49-62`. **Test:** `[DIFETTO T-174]`.

#### T-175 — SoD-7 aggirabile riaprendo un incarico chiuso (Bassa)

**Riproduzione** (DP-011-01, responsabile Giulia):
1. Paolo secondo revisore → 201; Paolo anche primo → 400 `SAME_PERSON_DOUBLE_VALIDATION` (corretto).
2. `PATCH /oversight-assignments/<secondo>` `{validUntil: "2026-11-30"}` (oggi) → 200: incarico chiuso.
3. Paolo primo revisore → 201.
4. `PATCH /oversight-assignments/<secondo>` `{validUntil: "2099-12-31"}` → **200**: l'incarico chiuso torna attivo. Paolo è ora primo **e** secondo revisore attivo.

Lo stesso `PATCH` accetta anche una fine **retroattiva** (`2026-11-02` con oggi 30/11), che riscrive chi era incaricato nei mesi passati, e il registro chiama «Fine dell'assegnazione» anche la riapertura.

**Impatto.** Il controllo D5 («sempre 400, anche se assegnato in momenti diversi») si aggira. Con un altro primo revisore attivo il gate `reviewers` è soddisfatto e la doppia validazione dei casi assegnati a Paolo è fatta dalla stessa persona.

**Gravità: Bassa** (serve chi assegna, e le voci restano nel registro).

**Correzione.** `PATCH` solo per chiudere: `validUntil` nuovo ≤ quello attuale (o attuale nullo) e ≥ oggi; per riaprire, un incarico nuovo, che ripassa dal controllo SoD-7. **Dove:** `oversight/service.ts:493-512`. **Test:** `[DIFETTO T-175]`.

#### T-176 — Dati mensili per periodi assurdi (Bassa)

`POST /decision-points/:id/metrics` con `period: "0001-01"` o `"1999-01"` → **201**. Il controllo c'è solo verso il futuro (mese chiuso). I periodi compaiono tra gli «ultimi 6» del punto e nella storia. **Correzione:** non prima del mese di creazione dell'impiego o del punto (o al più 24 mesi indietro). **Dove:** `oversight/service.ts:569-573`. **Test:** `[DIFETTO T-176]`.

#### T-177 — CSV con lo stesso punto e mese ripetuto: una versione per riga (Bassa)

Un CSV di 500 righe identiche (`DP-012-01,2026-07,…`) → `imported: 500`, versione 500 del mese, 500 voci di registro, **~9,5 s** di transazione con il punto bloccato; nessun limite al ripetersi delle richieste. Con 30 righe: 30 versioni. **Impatto:** storia illeggibile («la precedente resta leggibile» × 500), crescita del registro, transazioni lunghe. **Correzione:** rifiutare nel file le righe con punto e mese già visti; facoltativo, un limite di versioni per mese. **Dove:** `routes/oversight.ts:404-433`. **Test:** `[DIFETTO T-177]`.

#### T-178 — Il registro dell'impiego scavalca la visibilità del presidio (Media)

**Riproduzione.** `GET /systems/<Selezione CV>/audit-trail` con l'intestazione di Chiara (Procurement), Sara (responsabile di altri impieghi) o Davide (HR) → **200** con le voci `oversight.*`. Sono 33 voci dopo il seed: creazione e categoria dei punti, progetto, incarichi con i nomi, verifiche delle condizioni, approvazione con motivazione, dati mensili, allarmi e verifiche anticipate. Le stesse persone ricevono **403/404** da `GET /decision-points/:id` e da `GET /systems/:id/oversight` (S.2). Davide vede anche le voci di DP-011-02, dove non è revisore.

**Impatto.** Riservatezza interna (stessa organizzazione): S.2 nega a Procurement tutto il presidio e a HR i punti dove non esamina, ma il registro dell'impiego (rotta già esistente, leggibile da tutti i ruoli) li mostra. Sull'impiego «Selezione CV» sono informazioni su un processo di selezione del personale.

**Gravità: Media.**

**Correzione.** Nel registro dell'impiego filtrare le voci `entityType = decision_point` (e `time_data_basis`) con la stessa regola di `canSeePoint`, o mostrarne solo una sintesi senza nomi né motivazioni a chi non vede il punto; stesso controllo per `GET /audit-trail` (oggi CAIO e auditor, coerente). **Dove:** rotta del registro dell'impiego e `oversight/service.ts:77-94` (`pointEvent` scrive `systemId`). **Test:** `[DIFETTO T-178]`.

#### T-179 — Parametri di produzione ancora senza limiti (Bassa)

Con `NODE_ENV=production` l'avvio è consentito con:
- `AUTH_MFA_REQUIRED_ROLES` vuoto (o solo `board`): nessun ruolo, nemmeno CAIO o amministratori, deve avere il secondo fattore;
- `AUTH_RESET_TTL_MINUTES` di un anno, `AUTH_INVITE_TTL_HOURS` di 10 anni, `AUTH_CHALLENGE_TTL_SECONDS` di 30 giorni;
- `AUTH_PUBLIC_BASE_URL=http://…` (i collegamenti stampati e inviati sono in chiaro).

Accettati anche, da valutare: `RATE_LIMIT_MAX` 10⁹, `MAX_UPLOAD_BYTES` 10 GB, `SECURITY_EVENTS_RETENTION_DAYS=0`, `CORS_ORIGINS=*` e `AUTH_TRUSTED_ORIGINS` in http (effetto non provato).

**Gravità: Bassa** (serve un errore di configurazione). **Correzione:** in `protectionProblems`: `mfaRequiredRoles` deve contenere almeno `admin` e `caio`; reimpostazione ≤ 24 h, invito ≤ 7 giorni, sfida ≤ 15 min; `AUTH_PUBLIC_BASE_URL` e origini fidate solo `https://`. **Test:** `[DIFETTO T-179]`.

### 0.4 Presidio «Sorveglianza umana»: che cosa regge

- **Isolamento tra organizzazioni.** Alfa → Beta: ogni rotta con l'ID del punto canarino (`DP-002-01`), dell'incarico e dell'impiego di Beta → 404 con lo stesso corpo dell'ID inesistente. ID di Beta nei corpi (`userId`, `systemIds`, `systemId`, `documentId`, `pointCode` nel CSV) → 400 generico o «Punto decisionale non trovato». Il canarino non compare in panoramica, dashboard, attività, azioni, registri di Alfa. Beta → Alfa (presidio di Beta acceso per la prova e poi rispento con la seconda conferma): stessi esiti.
- **Presidio spento.** Ogni rotta → 409 `MODULE_INACTIVE` senza dati, anche con ID di Alfa (nessun oracolo); riquadro della dashboard assente.
- **Ruoli e oggetti.** Matrice di S.2 rispettata sulle rotte del presidio (board 200/200/403, HR 403/403 e solo il punto dove è revisore, procurement 403 ovunque, auditor in sola lettura, responsabile solo i propri con 404 identico all'inesistente). Scritture negate a chi non deve. Board non assegnabile.
- **Schema chiuso.** `category` alla creazione, `status`, `designerId`, `createdBy`, `uploadedBy`, `reviewerName` → 400 con `details.field`; `__proto__` → 400.
- **Percorso.** Solo l'assegnatario completa; l'approvazione non si chiude con `complete` (`DECISION_REQUIRED`), si decide solo da assegnatario; il promemoria dei dati → `COMPLETE_FROM_OBJECT`; un incarico che inizia domani non soddisfa il gate `reviewers`; la categoria resta coerente con i fatti al gate (aggirare la motivazione di 200 caratteri cambiando i fatti dopo la categoria è bloccato dal gate `category`). Compliance su A/D e SoD-OVS-1 nei casi ordinari funzionano (salvo T-174).
- **Dati mensili.** Mesi non chiusi, negativi, decimali, oltre 10 milioni, stringhe, somme incoerenti → 400; un nuovo invio crea una versione, nessuna sovrascrittura (salvo T-176, T-177).
- **CSV.** Colonne non ammesse (nomi di persone) → 400 per tutto il file, nulla importato; celle con formule (`=`, `+`, `-`, `@`) rifiutate come «valore non valido», mai riportate; virgolette non chiuse → 400; 501 righe o 600 KB → 400; due file → 400; i motivi di scarto non riportano il contenuto. I nomi delle colonne sconosciute sono riportati nel messaggio (accorciati a 60 caratteri, in JSON): accettabile.
- **Documenti.** Tipo riconosciuto dal contenuto: HTML, SVG, HTML come `.txt`, eseguibile come `.pdf` → 415; nome con `../` salvato solo come nome base (`passwd.pdf`), file su disco con nome casuale.
- **CSRF e sessione vera** (Laura, password + TOTP): documenti (anche multipart), base dei tempi, dati mensili, CSV senza token o con `Origin` estranea → 403 `CSRF_INVALID`; con il token → 201/200. La sessione vince sull'intestazione `X-Demo-User`.
- **Lavori automatici.** 50 righe in allarme via CSV → una sola attività `oversight_alarm` aperta e nessuna seconda verifica anticipata; promemoria mensile con chiave per punto e mese, per tenant e solo a presidio attivo (letto nel codice).

**Osservazioni (non difetti):**
- **Attivazione.** Il CAIO accende il presidio da solo (200 immediato); la seconda conferma serve solo per spegnerlo. È la regola degli altri presidi, ma S.1 dice «attivabile con seconda approvazione»: allineare il contratto o il codice.
- **Nessuna conferma dell'identità recente** (`REAUTH_REQUIRED`) su `PUT /settings/oversight/internal-policy`. Togliere impieghi dalla policy interna li fa uscire dal perimetro e migliora la componente dello score. Da valutare, come per `/modules` (§0.D.4).
- HR carica documenti senza quota (25 MB a richiesta) che nessuno può scaricare; nessun limite di frequenza oltre quello globale.

### 0.5 Numeri della quinta tornata

| Esecuzione | Configurazione | Risultato |
|---|---|---|
| `v22` da solo | seed di base + seed della sorveglianza, limite per indirizzo alzato | **20 test: 14 superati, 6 falliti** — i sei `[DIFETTO]` T-174 … T-179, attesi |
| Suite completa | come sopra, `AGH_ALLOW_DESTRUCTIVE=1` | **38 file, 556 test: 536 superati, 6 falliti, 14 saltati** (615 s). I 6 falliti sono i `[DIFETTO]` di `v22`; nessuna regressione su v1–v21 con il seed della sorveglianza |

Prove manuali (script locali): flusso SoD completo (T-174); matrice dei ruoli; isolamento nei due sensi con attivazione e spegnimento del presidio di Beta; CSV (formule, BOM, `;`, limiti, 500 righe ripetute, 50 allarmi); documenti; CSRF con sessione vera; 30 combinazioni di configurazione di produzione.

### 0.6 Non provato nella quinta tornata

- Lavoro mensile dei promemoria eseguito davvero (letto nel codice, non lanciato: servirebbe spostare l'orologio).
- Concorrenza sulle scritture del presidio (due approvazioni o due import insieme), carico prolungato sul CSV.
- `CORS_ORIGINS=*` e `AUTH_TRUSTED_ORIGINS` in http: accettati all'avvio, effetto non provato.
- Frontend nel browser (CSP di produzione in pratica, schermate del presidio).
- Saturazione del rallentamento per indirizzo (come prima).

### 0.7 Test automatici della quinta tornata

`tests/specs/v22-oversight.test.ts` (20 test): isolamento e presidio spento (3), ruoli e schema chiuso (3), percorso e SoD (3, di cui `[DIFETTO T-174]` e `[DIFETTO T-175]`), dati mensili (2, `[DIFETTO T-176]`), CSV e documenti (4, `[DIFETTO T-177]`), CSRF e registro (2, `[DIFETTO T-178]`), configurazione e frontend (3: `[T-173 riprova]`, `[DIFETTO T-179]`, `[T-164 riprova]`).

---

## 0.D Quarta riprova (auth-0.1.4)

### 0.0 Per il proprietario: quanto è sicura oggi

**Il backend dell'accesso non ha più difetti aperti di gravità media o alta. Per una demo con dati finti va bene. Per la rete con dati veri mancano la parte frontend di T-164, alcune regolazioni di configurazione e il test esterno.**

Ho riattaccato le tre correzioni dichiarate senza fidarmi del rapporto dello sviluppatore:
- **T-170 (la sessione rubata che si rinnova da sola) è chiuso.** Ruotare la sessione senza password e codice non allunga più né la finestra delle azioni forti né il limite delle 8 ore. L'ho verificato con «esci da tutti i dispositivi» ripetuto, con il cambio password a secondo fattore attivo e con un'istanza a scadenza assoluta di 90 s: la sessione nuova muore a 90 s dall'accesso, non dalla rotazione. Nessun altro percorso ricrea una sessione «fresca» senza password (e codice, se attivo).
- **T-171 (configurazioni che svuotano le protezioni) è chiuso.** Le scritture alternative di «tutti gli IPv4» e le somme di reti strette sono rifiutate; ho controllato con la stessa libreria che usa Fastify che nessun elenco accettato faccia fidare di un client pubblico qualsiasi.
- **T-172 (comando di recupero) è chiuso.** Eseguito davvero su `agh_sec`: con le credenziali dell'applicazione si rifiuta senza toccare nulla; con il proprietario funziona e il registro annota azzeramento del secondo fattore, utente del database, utente del sistema e macchina.

Resta **un difetto basso nuovo**, solo di configurazione:
- **T-173.** I minimi di produzione lasciano ancora valori che di fatto spengono una protezione: coda del rallentamento a 1 (torna il 429 di T-166), nessun limite a durata delle sessioni e parametri di Argon2.

**Che cosa resta da fare prima di metterla in rete, in ordine:**
1. Parte frontend di T-164: CSP e HSTS come intestazioni HTTP del server che ospita il frontend, font in locale.
2. T-173: minimi più alti (coda ≥ 16, attesa ≥ 5 s) e tetti a durata delle sessioni e parametri di Argon2.
3. Configurazione di produzione: `NODE_ENV=production`; `AUTH_MFA_ENCRYPTION_KEY` da un gestore di segreti; `TRUST_PROXY` con il solo indirizzo del proxy; TLS e HSTS sul proxy; almeno **due amministratori** per organizzazione; credenziali del proprietario del database fuori dal server (servono solo per il comando di recupero).
4. **Penetration test esterno** (§8 e §9), con la saturazione del rallentamento per indirizzo (§0.C.5), che qui non ho misurato.

### 0.1 Stato di ogni difetto

| Difetto | Stato finale | Ultima verifica |
|---|---|---|
| T-154 blocco per indirizzo | **Chiuso** | Quarto giro, `[IP-PREDEFINITO]`: 52 errori dallo stesso indirizzo, l'utente con la password giusta entra rallentato. |
| T-155 tentativi in parallelo | **Chiuso** | Quarto giro: v19/v20 verdi; `reauthenticate` 20 in parallelo → al più 4 errori valutati. |
| T-156 blocco mirato | **Chiuso** | Quarto giro (v19/v20). |
| T-157 secondo fattore senza password | **Chiuso** | Quarto giro (v19 e nuovo test v21: `mfa/enable` dalla sessione senza password → 400). |
| T-158 azzeramento del proprio fattore | **Chiuso** | Quarto giro (v20). |
| T-159 allegati fuori perimetro | **Chiuso** | Quarto giro (v19). |
| T-160 configurazione fail-open | **Chiuso** | Quarto giro (v19/v20). |
| T-161 JSON annidato | **Chiuso** | Quarto giro (v19). |
| T-162 eventi senza indirizzo | **Chiuso** | Quarto giro (v19). |
| T-163 igiene dei segreti | **Chiuso** | Quarto giro (v19). |
| T-164 intestazioni | **Chiuso per le API; aperto per il frontend** | CSP nel `<meta>` e Google Fonts (`frontend/`, non toccato). |
| T-165 azioni forti senza conferma | **Chiuso** | Con T-170 chiuso la riserva cade: oltre la finestra `invite` e `logout-everywhere` → 403 `REAUTH_REQUIRED`; serve password + codice. |
| T-166 saturazione del rallentamento | **Chiuso con riserva** | Quarto giro `[IP-PREDEFINITO]`: con 3 richieste dell'attaccante in volo la titolare entra. Saturazione completa non misurata (§0.C.5); configurabile a coda 1 (T-173). |
| T-167 cookie di dispositivo | **Chiuso** | Quarto giro (v20/v21). |
| T-168 `security_events` | **Chiuso** | Quarto giro (v20). |
| T-169 `TRUST_PROXY` e soglie | **Chiuso** | Con T-171 chiuso. |
| T-170 rinnovo con `logout-everywhere` | **Chiuso** | §0.2. |
| T-171 `TRUST_PROXY` mappati e soglie | **Chiuso** (resto in T-173) | §0.2. |
| T-172 comando di recupero | **Chiuso** | §0.2. |
| T-173 minimi di produzione | **Aperto (Bassa)** | §0.3. |
| Rischio CSRF con `challengeId` | **Chiuso** | Quarto giro (v21). |
| `recordedAt` (0.9.4) | **Corretto** | Quarto giro (v21). |

### 0.2 Riprova di T-170, T-171, T-172

**T-170 — chiuso.** Lettura del codice: `createSession(tx, acc, inherit)` scrive `reauthenticated_at = least(ultima autenticazione, now())` ed `expires_at = least(scadenza della sessione d'origine, now() + 8 h)`; `resolveSession` legge `coalesce(reauthenticated_at, created_at)`. Usano `inherit`: `logout-everywhere` e `password/change` con secondo fattore attivo. Senza `inherit` (sessione «fresca») restano solo i percorsi che verificano davvero l'identità: accesso con password (+ codice), `mfa/verify`, `mfa/enable` (sfida del primo accesso, oppure password attuale + codice dalla sessione), `mfa/disable` (password + codice), `password/change` senza secondo fattore (la password è l'intera prova). Prove:
- Finestra predefinita, Stefano: tre `logout-everywhere` di fila a 2 s l'uno dall'altro → `recentAuthUntil` ed `expiresAt` identici a quelli dell'accesso (scarto < 1 s); `Max-Age` del cookie ridotto al tempo residuo; la sessione precedente → 401.
- Valeria, secondo fattore attivato dalla sessione: `password/change` dopo 2,5 s → finestra e scadenza invariate; poi `logout-everywhere` → ancora invariate.
- Con la sola sessione (senza password o codice): `mfa/setup` → 409 se il fattore è attivo (altrimenti genera solo un segreto in attesa, che senza password non si attiva: `mfa/enable` → 400); `mfa/enable` con sfida inventata → nessun cookie; `mfa/disable` e `reauthenticate` senza codice → rifiutati. Nessun rinnovo.
- Finestra di 30 s, Anna: `logout-everywhere` a 17 s → 200 con la stessa `recentAuthUntil`; a 32 s un nuovo `logout-everywhere` e `invite` → 403 `REAUTH_REQUIRED`; `reauthenticate` con la sola password → 400; con password + codice → 200 e `invite` → 200.
- **Scadenza assoluta, istanza con `AUTH_ABSOLUTE_TIMEOUT_SECONDS=90`:** accesso a t=0, `logout-everywhere` a t=20 s (nuova `expiresAt` = t0+90 s, `Max-Age=70`), attività ogni 15 s: 200 fino a 80,7 s, **401 a 95,8 s**. Prima della correzione sarebbe vissuta fino a 110 s, e all'infinito con la catena.

Il test `[DIFETTO T-170]` del terzo giro si aspettava 200 dal **secondo** `logout-everywhere`, fatto a 34 s con finestra di 30 s: aveva successo solo grazie al difetto. Lo sviluppatore ha ragione: ora quel 403 è la prova che la catena è spezzata. Il test è stato riscritto come `[T-170 riprova][FINESTRA-BREVE]` (sopra).

**T-171 — chiuso.** Configurazione caricata senza server, ogni elenco accettato verificato con `@fastify/proxy-addr` su 2000 client IPv4 sparsi:
- rifiutate: `::ffff:0:0/96`, `::ffff:0.0.0.0/96`, `0:0:0:0:0:ffff:0:0/96`, `::FFFF:0:0/97`, `::/80` e `::/32` (contengono i mappati), `::ffff:1.0.0.0/103`, tre /8, una /8 + due mappate /104, 513 reti /16, tre /32 IPv6, zona `%eth0`, ottale `010.…`, prefisso `/+8`, spazi, gruppi di 5 cifre;
- accettate e innocue: `::ffff:1.0.0.0/104` (= `1.0.0.0/8`), due /8, 512 reti /16, `::/96` e `64:ff9b::/96` (non toccano i client IPv4), parole chiave. Nessun client pubblico fuori dalle reti dichiarate risulta fidato.
- Le parole chiave (`uniquelocal` ecc.) non entrano nel conteggio: reti private, accettabile.
- Produzione: rifiutati coda 0, attesa 0 e 999 ms, concorrenza 100000, tetto 1 e 99, blocco 1 s, finestra di errori 59 s, finestra di conferma 29 e 3601 s, valori non numerici o negativi. Accettati i valori predefiniti. Il resto è in T-173.

**T-172 — chiuso.** Comando eseguito davvero su `agh_sec` (senza leggere `backend/.env`: `DOTENV_CONFIG_PATH` verso un file inesistente; collegamento oscurato in uscita):
- con `agh_app` e `--reset-mfa`: «Credenziali del database non ammesse…», uscita 1, **nessuna modifica** (secondo fattore ancora attivo, epoca invariata);
- con `agh_owner` e `--reset-mfa`: riuscito; secondo fattore azzerato, epoca dei dispositivi +1, sessioni aperte 0; nel registro `after = {"purpose":"reset","resetMfa":true,"dbUser":"agh_owner","osUser":…,"host":…}` e il riassunto dice «secondo fattore azzerato; eseguito da …».
- Limite (non difetto): il controllo è nel comando, non nel database. Con `psql` come `agh_app` lo stesso `update auth_accounts set is_admin = true, mfa_secret_enc = null …` riesce (provato dentro una transazione annullata). È inevitabile finché il server gestisce le tabelle `auth_*` con le sue credenziali: conta proteggerle (§0.0 punto 3). `osUser` e `host` sono dichiarati dalla macchina che esegue il comando: utili, non prova forense.

### 0.3 Difetto nuovo del quarto giro

#### T-173 — Minimi di produzione ancora troppo bassi o assenti (Bassa)

**Riproduzione** (`NODE_ENV=production`, chiave presente, `assertSafeStartup(loadConfig())`): avvio consentito con
- `AUTH_IP_SLOWDOWN_QUEUE=1`: con 32 posti + 1 in coda occupati dall'attaccante, chi arriva riceve 429 subito, cioè T-166 come con coda 0; e `AUTH_IP_SLOWDOWN_QUEUE_WAIT_MS=1000` ha quasi lo stesso effetto;
- `AUTH_IP_SLOWDOWN_QUEUE=10000` con attesa 120 s: fino a 10000 richieste in sospeso per indirizzo (memoria);
- `AUTH_ABSOLUTE_TIMEOUT_SECONDS` di 10 anni e `AUTH_IDLE_TIMEOUT_SECONDS` di 30 giorni;
- `AUTH_ARGON2_MEMORY_KIB=8` con `AUTH_ARGON2_PASSES=1` (hash delle password molto più deboli del minimo OWASP, 19 MiB × 2);
- `AUTH_FORGOT_MAX_PER_WINDOW=100000`.

**Gravità: Bassa** (serve un errore di configurazione; i valori predefiniti sono corretti).

**Correzione.** In `protectionProblems`: coda ≥ 16 e ≤ 1000, attesa ≥ 5000 ms; assoluta ≤ 24 h e inattività ≤ 8 h; Argon2 almeno 19456 KiB × 2 (o 12288 × 3, 9216 × 4, come da cheat sheet); recupero password ≤ 20 per finestra.

**Dove:** `backend/src/config.ts:345-364`. **Test:** prova manuale (`cfg-probe4`); il test `[T-171 riprova]` copre i valori già rifiutati.

### 0.4 Rischi residui (non difetti)

- **Oracolo della password in `reauthenticate`** (non toccato, servirebbe cambiare il frontend): con il secondo fattore attivo, password sbagliata → `INVALID_CURRENT_PASSWORD`, giusta con codice sbagliato → `INVALID_CODE`. Limitato a 5 tentativi per ciclo di blocco; serve comunque il codice.
- **IPv6:** limiti per indirizzo intero, non per rete /64.
- **Tetto globale (2000):** esauribile da chi ha molti indirizzi.
- **Configurazione di dominio senza conferma dell'identità:** `PATCH /modules/:key`, politiche, impostazioni dell'assistente.
- **Le credenziali applicative possono tutto sulle tabelle `auth_*`** (vedi T-172 sopra).
- **Cambio password senza secondo fattore** rinnova finestra e scadenza: è corretto (la password è l'intera prova), ma per chi non ha il secondo fattore una password rubata più una sessione rubata valgono come un accesso nuovo, come prima.

### 0.5 Numeri del quarto giro

Istanza 3100, seed azzerato prima di ogni esecuzione, modello finto, una suite alla volta.

| Esecuzione | Configurazione | Risultato |
|---|---|---|
| `v21` da solo | limite per indirizzo alzato, finestra predefinita | **9 test: 6 superati, 3 saltati** (`[FINESTRA-BREVE]`) |
| `v18` + `v19` + `v20` + `v21` | come sopra | **57 test: 50 superati, 0 falliti, 7 saltati** (3 `[FINESTRA-BREVE]`, 3 `[IP-PREDEFINITO]`, demo spenta) |
| `v21` solo `[FINESTRA-BREVE]` | `AUTH_REAUTH_WINDOW_SECONDS=30` | **3 su 3 superati** (riprova T-170, finestra scaduta e conferma, raffica su `reauthenticate`) |
| prova manuale scadenza assoluta | finestra 30 s, assoluta 90 s, inattività 60 s | sessione ruotata a 20 s → **401 a 95,8 s** (ereditata) |
| `v19` + `v20` solo `[IP-PREDEFINITO]` | limiti predefiniti, `AGH_V19_IP_LOCKOUT=1` | **3 su 3 superati** |
| Suite completa (37 file, 9 min 3 s) | limite per indirizzo alzato, `AGH_ALLOW_DESTRUCTIVE=1` | **536 test: 522 superati, 0 falliti, 14 saltati** (configurazioni speciali, `[IP-PREDEFINITO]`, `[FINESTRA-BREVE]`, demo spenta). `tenant-isolation` su `GET /dashboard` passa in 26,4 s: lento sotto carico (macchina condivisa, circa 500 MB liberi), non sbagliato |

Un primo lancio della suite completa senza `AGH_ALLOW_DESTRUCTIVE=1` (errore mio) aveva saltato 280 test e segnalato un errore non gestito di vitest; non conta, è stato ripetuto come sopra.

### 0.6 Non provato nel quarto giro

- Saturazione completa della coda del rallentamento (come nel terzo giro, §0.C.5): non ripetuta per non caricare la macchina condivisa.
- Tetto globale a pieno carico, più istanze, proxy e IPv6 reali.
- Comando `create-admin` senza `--reset-mfa` e con un superutente diverso dal proprietario (letto nel codice, non eseguito).
- Frontend nel browser; modello vero (non serve).

### 0.7 Test automatici del quarto giro

`tests/specs/v21-retest-owasp.test.ts`:
- nuovi `[T-170 riprova]` (catena di `logout-everywhere`; cambio password con secondo fattore; percorsi alternativi con la sola sessione) con la finestra predefinita;
- `[DIFETTO T-170][FINESTRA-BREVE]` riscritto come `[T-170 riprova][FINESTRA-BREVE]`;
- `[DIFETTO T-171]` diventato `[T-171 riprova]`, con le nuove scritture rifiutate e la verifica con `@fastify/proxy-addr`.

---

## 0.C Terza riprova (auth-0.1.3)

### 0.0 Per il proprietario: quanto è sicura oggi

**Molto più solida di questa mattina. Per una demo con dati finti va bene. Per la rete con dati veri mancano una correzione di gravità media, alcune regolazioni e il test esterno.**

Le fondamenta hanno retto a tre giri di attacchi:
- password con Argon2id;
- sessioni lato server;
- difesa CSRF doppia;
- isolamento delle organizzazioni;
- tentativi limitati anche in parallelo;
- secondo fattore senza scorciatoie.

Dei 16 difetti trovati da T-154 a T-169, **15 sono chiusi**. Resta aperta solo la parte frontend di T-164 (intestazioni HTTP e font esterni), che non dipende dal backend.

La terza riprova trova **un difetto medio**:
- **T-170.** «Esci da tutti i dispositivi» rinnova da sé l'«autenticazione recente». Chi ruba la sessione di un amministratore nei 5 minuti successivi al suo accesso può tenerla attiva all'infinito e fare tutto senza la password, chiudendo fuori il titolare.

E due difetti bassi, che richiedono un errore di configurazione o l'accesso al server:
- **T-171.** Configurazioni sbagliate ancora accettate: `TRUST_PROXY=::ffff:0:0/96`, oppure code e tetti del rallentamento svuotati in produzione.
- **T-172.** Il comando di recupero dell'amministratore funziona anche con le credenziali dell'applicazione, non solo con quelle del proprietario. Inoltre il registro non annota l'azzeramento del secondo fattore.

**Che cosa resta da fare prima di metterla in rete, in ordine:**
1. Correggere **T-170**: la sessione nuova di «esci da tutti i dispositivi» deve ereditare l'istante dell'ultima autenticazione e la scadenza assoluta della sessione da cui nasce.
2. Correggere T-171 e T-172 (configurazione e comando di recupero) e la parte frontend di T-164: CSP e HSTS come intestazioni HTTP del server che ospita il frontend, font in locale.
3. Configurazione di produzione:
   - `NODE_ENV=production`;
   - chiave `AUTH_MFA_ENCRYPTION_KEY` presa da un gestore di segreti;
   - `TRUST_PROXY` con il solo indirizzo del proxy;
   - TLS e HSTS sul proxy;
   - almeno **due amministratori** per organizzazione.
4. **Penetration test esterno** (§8 e §9), con particolare attenzione alla negazione del servizio sul rallentamento per indirizzo (§0.4), che qui non ho potuto misurare a fondo per i limiti della macchina.

### 0.1 Stato di ogni difetto

| Difetto | Stato finale | Riprova del terzo giro |
|---|---|---|
| T-154 blocco per indirizzo | **Chiuso** | 52 errori dallo stesso indirizzo: l'utente con la password giusta entra con circa 1 s di ritardo. |
| T-155 tentativi in parallelo | **Chiuso** | Raffiche parallele valutate al più 5: password, TOTP, codici di recupero, collegamenti, cambio password e la nuova `reauthenticate` (20 in parallelo → al più 4 errori, poi 429). |
| T-156 blocco mirato | **Chiuso** | Cookie di dispositivo, nessun oracolo. |
| T-157 secondo fattore senza password | **Chiuso** | — |
| T-158 azzeramento del proprio fattore | **Chiuso** | 409 `CANNOT_RESET_SELF`. |
| T-159 allegati fuori perimetro | **Chiuso** | — |
| T-160 configurazione fail-open | **Chiuso** | — |
| T-161 JSON annidato | **Chiuso** | — |
| T-162 eventi senza indirizzo | **Chiuso** | — |
| T-163 igiene dei segreti | **Chiuso** | — |
| T-164 intestazioni | **Chiuso per le API; aperto per il frontend** | CSP nel `<meta>` e Google Fonts in `frontend/vite.config.ts:13-14`. |
| T-165 collegamento per sé / azioni forti | **Chiuso con riserva → T-170** | `invite` su sé → 409 `CANNOT_INVITE_SELF`, anche con l'ID in maiuscolo. Con `X-Demo-User` → 403. Oltre la finestra `invite` e `logout-everywhere` → 403 `REAUTH_REQUIRED`. `reauthenticate` chiede il token CSRF e il codice se il secondo fattore è attivo, non emette cookie ed è limitata a 5 tentativi. Altre azioni «amministrative» fuori da `/users` (`PATCH /modules/:key`, politiche, impostazioni dell'assistente) non chiedono la conferma: sono configurazione di dominio, non presa di account. |
| T-166 saturazione del rallentamento | **Chiuso con riserva** | Con 3 richieste dell'attaccante sempre in volo la titolare entra (test `[IP-PREDEFINITO]`). Con il cookie entra subito. La saturazione completa (circa 96 richieste in volo dallo stesso indirizzo) resta possibile per costruzione: §0.4. |
| T-167 cookie di dispositivo | **Chiuso** | Il vecchio cookie è respinto dopo: cambio password, reimpostazione con collegamento, disattivazione e riattivazione, azzeramento del secondo fattore da parte dell'amministratore, attivazione del secondo fattore, `logout-everywhere`, recupero da riga di comando. Il cookie nuovo è accettato. Respinti anche: data di emissione spostata, formato v1, cookie di un altro account. |
| T-168 `security_events` | **Chiuso** | User agent con C1 (`U+009B`, `U+0085`) e trattino morbido → sostituiti da spazi. 120 rifiuti CSRF da 120 indirizzi, 10 alla volta, con tetto 50 → **50 righe + 1 di troppo pieno** (prima 90). |
| T-169 `TRUST_PROXY` e soglie | **Chiuso con riserva → T-171** | Rifiutate `0.0.0.0/0`, `::/0`, `0.0.0.0/1,128.0.0.0/1` e `10.0.0.0/7`. In produzione rifiutato `AUTH_IP_SLOWDOWN_MAX_MS=0`. |
| Rischio CSRF con `challengeId` | **Chiuso** | Con una sessione valida, `mfa/setup` e `mfa/enable` con `challengeId` senza token → 403. Con un cookie inventato il primo accesso funziona come prima. |
| `recordedAt` (0.9.4) | **Corretto** | Presente su ogni voce e successivo alla data del fatto retrodatato. Stesse regole di prima: il responsabile di un altro impiego non vede le righe dell'impiego altrui; il board vede solo la sintesi; un altro tenant non vede nulla. |

### 0.2 Difetti nuovi del terzo giro

#### T-170 — «Esci da tutti i dispositivi» rinnova da sé l'autenticazione recente (Media)

**Riproduzione** (istanza con `AUTH_REAUTH_WINDOW_SECONDS=30` per non aspettare 5 minuti; Anna, amministratrice di Beta):
```
t=0 s   accesso completo (password + TOTP)                       → sessione S0, recentAuthUntil = t+30
t=21 s  POST /auth/logout-everywhere (S0, token)                  → 200, sessione S1, recentAuthUntil = t+51
t=40 s  POST /users/<altro>/invite (S1)                            → 200 (collegamento di reimpostazione)
        POST /auth/logout-everywhere (S1)                          → 200, sessione S2
t=65 s  POST /users/<altro>/invite (S2)                            → 200
```
Senza la catena, oltre la finestra si riceve 403 `REAUTH_REQUIRED` (corretto).

**Impatto.** `createSession` dà alla sessione nuova un `created_at` nuovo, che vale come «autenticazione appena fatta». Chi ottiene la sessione di un amministratore nei 5 minuti dopo un accesso o una conferma può:
- rinnovarla per sempre ogni 4 minuti. Ogni sessione nuova riceve anche una scadenza assoluta nuova: il limite di 8 ore non vale più (da codice, `service.ts:123`);
- con la prima chiamata chiudere tutte le sessioni del titolare e revocarne i cookie di dispositivo;
- fare tutte le azioni forti (collegamenti di reimpostazione, azzeramento del secondo fattore, disattivazioni) senza mai conoscere password o codice.

È esattamente lo scenario che T-165 voleva chiudere.

**Gravità: Media.**

**Correzione.** Nelle rotazioni che non verificano credenziali (oggi `logout-everywhere`), la sessione nuova eredita `authenticated_at` (o `reauthenticated_at`) e la scadenza assoluta della sessione da cui nasce. In generale, «recente» deve dipendere solo da una verifica di password o codice, mai dalla creazione di una sessione.

**Dove:**
- `backend/src/routes/auth.ts:524-540`;
- `backend/src/auth/service.ts:123,187`.

**Test:** `[DIFETTO T-170][FINESTRA-BREVE]`.

#### T-171 — `TRUST_PROXY` e soglie di produzione: restano configurazioni che svuotano le protezioni (Bassa)

**Riproduzione** (configurazione caricata senza server; comportamento verificato con `@fastify/proxy-addr`):
- `TRUST_PROXY=::ffff:0:0/96` (anche `::ffff:0.0.0.0/96`) è accettata (/96 ≥ /32). Fastify la applica agli indirizzi IPv4 mappati: con un client `203.0.113.9` e `X-Forwarded-For: 1.2.3.4` l'indirizzo diventa `1.2.3.4`. In pratica significa fidarsi di qualunque client IPv4, come `true`.
- Un elenco di 256 reti /8 è accettato (copre tutto IPv4).
- In produzione sono accettati:
  - `AUTH_IP_SLOWDOWN_QUEUE_WAIT_MS=0` o `AUTH_IP_SLOWDOWN_QUEUE=0`: torna il 429 immediato di T-166;
  - `AUTH_IP_SLOWDOWN_CONCURRENCY=100000`;
  - `AUTH_SLOWDOWN_GLOBAL_MAX=1`: ogni accesso rallentato riceve 429;
  - `AUTH_LOCK_BASE_SECONDS=1` con `AUTH_LOCK_MAX_SECONDS=1`: blocco di 1 secondo, cioè nessun blocco.

**Gravità: Bassa** (richiede un errore di configurazione).

**Correzione.**
- Per `TRUST_PROXY`: valutare la copertura complessiva, non la singola voce, e rifiutare `::ffff:0:0/96` e ogni rete mappata più ampia di /104.
- In produzione: coda ≥ 1, attesa ≥ 1000 ms, tetto globale ≥ 100, blocco massimo ≥ 60 s.

**Dove:** `backend/src/config.ts:140-165,258-271`. **Test:** `[DIFETTO T-171]`.

#### T-172 — Comando di recupero: credenziali applicative sufficienti, registro incompleto (Bassa)

**Riproduzione.** `npx tsx src/auth/create-admin.ts --tenant <Beta> --email <amministratrice> --reset-mfa`, eseguito con `DATABASE_ADMIN_URL` impostata alle credenziali **applicative** (`agh_app`, quelle che il server usa a ogni avvio). Esito: riuscito, con il collegamento di reimpostazione stampato. Nel registro la riga `auth.admin_bootstrapped` ha `after = {"purpose":"reset","expiresAt":…}`: non dice che il secondo fattore è stato azzerato e non dice chi ha eseguito il comando.

**Impatto.** Il contratto dice che serve l'accesso come proprietario. Per un utente già esistente bastano invece le credenziali che stanno nell'ambiente del server. Chi le ha può comunque già modificare le tabelle `auth_*`, quindi il rischio in più è basso. Resta però un percorso semplice e documentato per prendersi l'amministratore, che nel registro non si distingue da un recupero legittimo.

**Gravità: Bassa.**

**Correzione.**
- Rifiutare il comando se l'utente del database non è il proprietario dello schema (`select current_user` contro il proprietario di `auth_accounts`).
- Registrare in `after`: `resetMfa`, l'utente del sistema operativo e il nome della macchina.
- Annullare anche le sfide aperte (`auth_challenges`).

**Dove:** `backend/src/auth/create-admin.ts:32-101`. **Test:** verifica manuale (comando eseguito su `agh_sec`; il collegamento stampato non è stato riportato).

### 0.3 Rischi residui (non difetti)

- **Oracolo della password in `reauthenticate`:** con il secondo fattore attivo, password sbagliata → `INVALID_CURRENT_PASSWORD`, password giusta e codice sbagliato → `INVALID_CODE`. Chi ha una sessione rubata sa se ha indovinato la password. Vale già per `password/change`, è limitato a 5 tentativi per ciclo di blocco e serve comunque il codice. Accettabile; in alternativa, una risposta unica.
- **IPv6:** i limiti per indirizzo usano l'indirizzo intero. Chi ha una rete /64 cambia indirizzo a piacere e azzera rallentamento e contatori per indirizzo. Il blocco per account resta. Da valutare: aggregare per /64.
- **Tetto globale (2000):** vale solo per gli indirizzi già oltre la soglia. Un attaccante con molti indirizzi lo può esaurire e lasciare in 429 gli altri indirizzi rallentati, per esempio altre reti condivise dove ha già provocato 50 errori.

### 0.4 Numeri del terzo giro

Istanza 3100, seed azzerato prima di ogni esecuzione, modello finto.

| Esecuzione | Configurazione | Risultato |
|---|---|---|
| `v18` + `v19` + `v20` + `v21` | limite per indirizzo alzato, finestra predefinita | **55 test: 46 superati, 2 falliti, 7 saltati.** Falliti: `[DIFETTO T-171]` (atteso) e il primo testo del test `recordedAt`, che cercava l'evento con il campo sbagliato. Corretto e rieseguito da solo: passa. In v20 passano ora i `[DIFETTO]` T-165, T-167 e T-169 |
| `v21` solo `[FINESTRA-BREVE]` | `AUTH_REAUTH_WINDOW_SECONDS=30` | **3 test: 2 superati, 1 fallito** (`[DIFETTO T-170]`: `invite` → 200 a 66 s dall'ultima password, con finestra di 30 s) |
| `v19` + `v20` solo `[IP-PREDEFINITO]` | limiti predefiniti, `AGH_V19_IP_LOCKOUT=1` | **3 su 3 superati**: riprova T-154; 80 collegamenti → al più 50; `[DIFETTO T-166]` con 3 richieste dell'attaccante in volo: la titolare entra |
| Suite completa (37 file, 7 min 53 s) | limite per indirizzo alzato | **534 test: 519 superati, 1 fallito, 14 saltati.** L'unico fallito è `[DIFETTO T-171]`, atteso. Il test di `tenant-isolation` su `GET /dashboard` passa in 15,6 s: è lento sotto carico, non sbagliato (il timeout della suite è 240 s). Saltati: configurazioni speciali, `[IP-PREDEFINITO]`, `[FINESTRA-BREVE]`, demo spenta |

Prove manuali (script locali):
- riautenticazione e catena di `logout-everywhere`;
- revoca del cookie v2 per ogni evento;
- `security_events` con tetto 50 e proxy fidato simulato;
- configurazione con 25 combinazioni;
- `@fastify/proxy-addr` con `::ffff:0:0/96`;
- comando `create-admin` su `agh_sec`, con credenziali applicative e del proprietario.

### 0.5 Non provato nel terzo giro

- **Saturazione completa della coda del rallentamento** (circa 96 richieste in volo dallo stesso indirizzo): l'ho avviata e poi interrotta, per non caricare la macchina condivisa (meno di 400 MB liberi). Dal codice (`slowdown.ts:67-96`): oltre 32 posti e 64 in coda per indirizzo la risposta è 429 immediato. Con il ritardo massimo di 8 s si liberano circa 4 posti al secondo, quindi la coda piena si smaltisce in circa 16 s, oltre l'attesa massima di 15 s. Chi arriva dietro la coda riceve 429. Per tenerla piena bastano circa 96 connessioni aperte da un solo client, a circa 6 richieste al secondo. **La dichiarazione «paragonabile al limite globale» è ottimistica.** Il limite globale (1000/min) richiede circa 17 richieste al secondo; la coda ne richiede meno, ma 96 connessioni contemporanee. Da misurare nel test esterno.
- Tetto globale di 2000 a pieno carico, più istanze, proxy reale, IPv6 reale.
- Frontend nel browser; modello vero (non serve).

### 0.6 Test automatici del terzo giro

- `tests/specs/v21-retest-owasp.test.ts` (nuovo):
  - logout-everywhere e cookie v2;
  - CSRF con `challengeId`;
  - `recordedAt`;
  - `[DIFETTO T-171]`;
  - a finestra breve: `[DIFETTO T-170]`, finestra scaduta e conferma, raffica su `reauthenticate`.
- In `v20` i test `[DIFETTO]` T-165, T-167 e T-169 ora passano.

---

## 0.B Seconda riprova delle correzioni (auth-0.1.2)

Lo sviluppatore ha dichiarato chiusi T-154 … T-164. Ho rifatto gli attacchi da capo sull'istanza 3100, senza basarmi sul suo rapporto: lettura del codice nuovo (`slowdown.ts`, `throttle.ts`, `security-events.ts`, `routes/auth.ts`, `users-admin.ts`, `app.ts`, `config.ts`, migrazione `0016`) e richieste reali, con il limite per indirizzo predefinito (50) e con il limite alzato.

### 0.1 Esito per difetto

| Difetto | Esito | Che cosa ho provato |
|---|---|---|
| **T-154** blocco per indirizzo | **Chiuso con riserva** → T-166 | Dopo 52 errori dallo stesso indirizzo un altro utente con la password giusta entra (rallentato di circa 1 s). `X-Forwarded-For` senza `TRUST_PROXY` non cambia nulla; `TRUST_PROXY=true`, `*` e `1` rifiutati all'avvio; con un proxy fidato, la rotazione di `X-Forwarded-For` non aggira il blocco per account. Collegamenti validi sempre ammessi. **Ma** un attaccante dietro lo stesso indirizzo occupa i 2 posti rallentati e chi non ha un cookie di dispositivo riceve solo 429 (T-166). |
| **T-155** tentativi in parallelo | **Chiuso** | Raffiche parallele: password (16 → 4 errori valutati, poi 429), TOTP e codici di recupero sulla stessa sfida (15 → 4), riautenticazione su `password/change` (20 → 4), collegamenti inventati (80 → 50 valutati, 30 respinti con 429). La prenotazione atomica (`INSERT … ON CONFLICT … RETURNING`) regge. |
| **T-156** blocco mirato | **Chiuso** (test corretto) | Con il cookie di dispositivo il titolare entra durante il blocco. Senza cookie password giusta e sbagliata ricevono lo stesso 429: nessun oracolo. Cookie inventato, alterato o di un altro account: nessun effetto (firma HMAC legata all'utente). Un cookie rubato concede all'attaccante 5 tentativi per ciclo di blocco, poi ricade nel blocco dell'e-mail. Riserva: il cookie non scade lato server e sopravvive al cambio password (T-167). |
| **T-157** secondo fattore senza password | **Chiuso** (test corretto) | `mfa/enable` dalla sessione: senza `currentPassword` → 400, con quella sbagliata → 400 `INVALID_CURRENT_PASSWORD`. Dopo un'attivazione riuscita l'altra sessione e la vecchia sessione corrente → 401, resta solo la nuova. `mfa/disable` chiede password e codice. `mfa/setup` dalla sessione non chiede la password: genera solo il segreto in attesa e non cambia i fattori (accettabile). |
| **T-158** azzeramento del proprio fattore | **Chiuso con riserva** → T-165 | `/users/<sé>/mfa/reset` → 409 `CANNOT_RESET_SELF`. Un secondo amministratore non esiste: le API non permettono di nominarne. **Ma** l'amministratore può generare per sé un collegamento di reimpostazione e cambiare la propria password senza quella attuale (T-165). |
| **T-159** allegati fuori perimetro | **Chiuso** | Il responsabile di un altro impiego riceve 404 sul download per ID. Il board riceve 403 su elenco e file. I permessi 0.9.3 (`canDownloadFiles`, `canUseDpaAsEvidence`, `canRunOwnTest`) sono calcolati con le stesse regole che il server applica alle azioni (`hasRole(VENDOR_PERMS…)`, `ownTestRoleAllowed`): non sono solo etichette. |
| **T-160** configurazione fail-open | **Chiuso** | Senza `NODE_ENV`, vuota, di soli spazi, `staging`, `dev` o `developmentx` → produzione: demo spenta, cookie `Secure`, avvio rifiutato senza chiave; demo e `AUTH_COOKIE_SECURE=false` rifiutati in produzione. Accettato ` Development ` (normalizzato). Riserva minore: `TRUST_PROXY=0.0.0.0/0` (T-169). |
| **T-161** JSON annidato | **Chiuso** | 100 000 livelli → 400; oltre 32 livelli → 400 «struttura troppo annidata». |
| **T-162** eventi senza indirizzo | **Chiuso con riserva** → T-168 | `security_events` registra indirizzo, user agent, HMAC dell'e-mail (mai in chiaro) e rifiuti CSRF, aggregati per 15 minuti. I caratteri C0 sono tolti, ma C1 (`U+009B`, `U+0085`) arrivano nella tabella; il tetto di righe nuove si supera con richieste in parallelo (T-168). |
| **T-163** igiene dei segreti | **Chiuso** | `.gitignore` alla radice con `.env`, chiave, `storage`, `.sec-env`, log; ACL di `backend/.auth-dev-key` ristretta al solo utente; seed e reimpostazione fissa solo con `NODE_ENV=development|test` dichiarato. Il contenuto della chiave non è stato letto. |
| **T-164** intestazioni | **Chiuso per le API, aperto per il frontend** | Sulle API: CSP `default-src 'none'`, `frame-ancestors 'none'`, Permissions-Policy, COOP, CORP, `X-Permitted-Cross-Domain-Policies`, anche sugli errori; HSTS solo con cookie `Secure` (corretto). Nel frontend la CSP resta nel `<meta>` con Google Fonts (`vite.config.ts:13-14`): fuori dal perimetro del backend. |

### 0.2 Difetti nuovi introdotti dalle correzioni (o rimasti scoperti)

#### T-165 — L'amministratore cambia la propria password senza quella attuale, con un collegamento generato per sé (Media)

**Riproduzione.** Sessione di un amministratore, nessuna password richiesta:
```
POST /api/v1/users/<proprio id>/invite            → 200 {"link": ".../password/imposta/<token>", "purpose": "reset"}
POST /api/v1/auth/password/reset {token, newPassword} → 204
POST /api/v1/auth/login {email, nuova password}     → 200 {"status":"mfa_required"}
```
**Impatto.** È la stessa scorciatoia chiusa per il secondo fattore (T-158), spostata sulla password. Chi ha in mano la sessione di un amministratore (computer lasciato aperto, sessione rubata) cambia la password del titolare senza conoscerla: aggira la riautenticazione di `/auth/password/change` e lo chiude fuori. Nel seed ogni organizzazione ha **un solo** amministratore: senza un secondo amministratore e senza l'invio di e-mail, il titolare non ha modo di rientrare da solo (serve l'intervento sul database). Più in generale, le azioni più forti dell'amministratore (collegamento per un altro utente, azzeramento del suo secondo fattore) non chiedono una riautenticazione: con una sessione di amministratore rubata si prende ogni altro account del tenant.

**Gravità: Media.**

**Correzione.**
- `POST /users/:id/invite` sul proprio account → 409, come `CANNOT_RESET_SELF` (per sé si usa `/auth/password/change`).
- Riautenticazione recente (password o codice del secondo fattore, per esempio negli ultimi 5 minuti) per `invite`, `mfa/reset` e `disable` su altri utenti.

**Dove:** `backend/src/routes/users-admin.ts:84-105`. **Test:** `[DIFETTO T-165]` in `v20-retest-owasp.test.ts` (verifica solo l'emissione, non usa il collegamento).

#### T-166 — Il rallentamento per indirizzo si satura: chi non ha il cookie di dispositivo riceve solo 429 (Media)

**Riproduzione** (limite predefinito, un solo client):
1. 50 accessi falliti con e-mail inventate dallo stesso indirizzo.
2. Tre richieste di accesso sbagliate sempre in volo (ognuna resta in attesa da 1 a 8 secondi e occupa uno dei 2 posti).
3. La titolare, con la password giusta, da un browser senza cookie di dispositivo: **10 tentativi su 10 → 429**. Nello stesso momento la titolare con il cookie entra in 93 ms, e i collegamenti di invito funzionano.

**Impatto.** Dietro un proxy o un NAT condiviso, chi accede da un dispositivo nuovo resta fuori finché dura l'attacco: un utente appena invitato, un browser nuovo, cookie cancellati, navigazione privata. Il costo per l'attaccante è minimo (3 richieste in parallelo, più 50 errori ogni 15 minuti). È molto meno grave di T-154, perché chi ha già effettuato l'accesso da quel dispositivo non è toccato, ma è sempre una negazione del servizio senza account.

**Gravità: Media.**

**Correzione** (una a scelta, o insieme):
- non rifiutare con 429 quando i posti sono pieni: mettere in coda con un tetto alto, oppure rallentare senza limite di concorrenza;
- riservare i posti per account: al più un tentativo rallentato in corso per e-mail, non per indirizzo;
- non far contare come «errore dell'indirizzo» i tentativi su e-mail inesistenti oltre un certo numero, e segnalare l'attacco (`security_events` lo vede già: `auth.login_slowdown_busy`).

**Dove:** `backend/src/routes/auth.ts:162-176`, `backend/src/auth/slowdown.ts:21-33`. **Test:** `[DIFETTO T-166][IP-PREDEFINITO]` (solo con `AGH_V19_IP_LOCKOUT=1`).

Nota: il limite globale di frequenza (`RATE_LIMIT_MAX`, 1000 al minuto per indirizzo) ha lo stesso effetto su tutti gli utenti dietro lo stesso indirizzo, con un costo più alto per l'attaccante. Esisteva già prima.

#### T-167 — Il cookie di dispositivo non scade lato server e sopravvive al cambio password (Bassa)

**Riproduzione.** Marco accede e riceve `agh_device`. Poi cambia la password (204) e un estraneo blocca l'e-mail con 5 errori. Senza cookie, nuova password → 429. Con il **vecchio** cookie e la nuova password → 200 `mfa_required`.

**Impatto.** Il cookie è `v1.<nonce>.<HMAC(nonce|utente)>`: non contiene una data e non è registrato nel database. La scadenza a 180 giorni è solo il `Max-Age` del browser. Chi lo ha copiato una volta (backup del profilo, macchina condivisa) lo può usare per sempre: non lo revocano né il cambio o la reimpostazione della password, né l'azzeramento del secondo fattore, né la disattivazione e riattivazione. In pratica concede 5 tentativi di password per ciclo di blocco anche quando l'e-mail è bloccata, senza il rallentamento per indirizzo. Gli attributi sono corretti: `HttpOnly`, `SameSite=Strict`, `Path=/`, `__Host-` e `Secure` in produzione.

**Gravità: Bassa.**

**Correzione.** Mettere nel cookie la data di emissione (firmata) e rifiutarlo oltre `AUTH_DEVICE_COOKIE_DAYS`. Legarlo a una «generazione» dell'account, aumentata a ogni cambio o reimpostazione della password, a ogni cambio dei fattori e alla disattivazione (per esempio includere `password_changed_at` nell'HMAC).

**Dove:** `backend/src/auth/crypto.ts:199-217`, `backend/src/routes/auth.ts:85-96`. **Test:** `[DIFETTO T-167]`.

#### T-168 — `security_events`: caratteri C1 nello user agent e tetto di righe superabile in parallelo (Bassa)

**Riproduzione.**
- Accesso con `User-Agent: prova\x9b31mROSSO\x85riga\xadx`. Nella tabella si trova `70726f7661 c29b 33316d524f53534f c285 72696761 c2ad 78`: `U+009B` (CSI a 8 bit) e `U+0085` (NEL) sono conservati.
- Con `SECURITY_EVENTS_MAX_NEW_PER_BUCKET=50` e 200 rifiuti CSRF da 200 indirizzi, a 10 in parallelo (proxy fidato simulato): **90 righe** nuove prima della riga di troppo pieno, invece di 50.

**Impatto.** Chi legge la tabella con `psql` in un terminale che interpreta C1 può vedere testo manipolato (righe spezzate, colori). Il contatore del tetto è in memoria e si aggiorna solo dopo l'inserimento: con molte richieste in parallelo il tetto si supera di circa il numero di richieste concorrenti, e riparte da zero a ogni riavvio. La crescita resta comunque limitata.

**Gravità: Bassa.**

**Correzione.** In `cleanUserAgent` togliere anche `\u0080-\u009F`, ` `, ` ` e i caratteri di direzione `‪-‮` e `⁦-⁩`. Incrementare il contatore prima di scrivere (prenotazione), oppure contare nel database.

**Dove:** `backend/src/auth/security-events.ts:35-39,72-95`. **Test:** verifica manuale (lettura di `security_events` in `agh_sec`).

#### T-169 — `TRUST_PROXY` accetta «tutti» in forma di rete; rallentamento azzerabile senza avviso (Bassa)

**Riproduzione** (configurazione caricata senza avviare il server):
- `TRUST_PROXY=true`, `*` o `1` sono rifiutati;
- ma `0.0.0.0/0` e `::/0` sono accettati, con lo stesso effetto di `true`: chiunque si sceglie l'indirizzo con `X-Forwarded-For` e aggira il rallentamento;
- in produzione `AUTH_IP_SLOWDOWN_MAX_MS=0` avvia il server con il rallentamento spento, senza alcun messaggio.

**Gravità: Bassa** (richiede un errore di configurazione).

**Correzione.** Rifiutare prefissi più larghi di /8 (IPv4) e /32 (IPv6) e la rete `0.0.0.0/0`. In produzione rifiutare `AUTH_IP_SLOWDOWN_MAX_MS` o `AUTH_IP_SLOWDOWN_BASE_MS` a 0, oppure scrivere almeno un avviso nel log.

**Dove:** `backend/src/config.ts:130-145,163-166,231-246`. **Test:** `[DIFETTO T-169]`.

### 0.3 Sui due test contestati

- **T-156 — ha ragione lo sviluppatore.** Il mio test chiedeva «non 429» al titolare con la password giusta durante il blocco, con una richiesta **identica** a quella dell'attaccante. Ma qualunque risposta diversa da 429 alla password giusta dice all'attaccante che l'ha indovinata: il blocco non servirebbe più. L'unica soluzione sicura è distinguere il titolare con qualcosa che l'attaccante non ha, cioè il cookie di dispositivo (OWASP, «device cookies»). Test riscritto (`[T-156 riprova]` in v19): con il cookie la titolare entra; senza cookie password giusta e sbagliata → stesso 429; cookie inventato o alterato → 429.
- **T-157 — ha ragione lo sviluppatore.** Il mio test controllava le altre sessioni dopo un'attivazione **rifiutata** (400), che non cambia i fattori: lì non c'è motivo di chiudere nulla. Test riscritto (`[T-157 riprova]` in v19): senza password o con la password sbagliata → 400 e altre sessioni intatte; dopo l'attivazione riuscita → altre sessioni e vecchia sessione 401, nuova 200.

### 0.4 Numeri della riprova

Istanza dedicata 3100, seed azzerato prima di ogni esecuzione, modello finto.

| Esecuzione | Configurazione | Risultato |
|---|---|---|
| `v19-owasp` + `v20-retest-owasp` | `AUTH_IP_MAX_FAILURES=100000` | **40 test: 33 superati, 3 falliti, 4 saltati.** I 3 falliti sono i `[DIFETTO]` nuovi: T-165, T-167, T-169. Tutti i `[DIFETTO]` di v19 (T-155 ×2, T-158, T-159, T-160, T-161) ora passano, insieme ai test riscritti di T-156 e T-157. Saltati: i 3 test `[IP-PREDEFINITO]` e la prova a demo spenta |
| Solo `[IP-PREDEFINITO]` (v19 + v20) | limiti predefiniti, `AGH_V19_IP_LOCKOUT=1` | **3 test: 2 superati** (riprova di T-154: la vittima entra in circa 1 s; 80 collegamenti inventati → al più 50 valutati, collegamento valido 200), **1 fallito** (`[DIFETTO T-166]`: 6 su 6 → 429) |
| `v18-auth` | `AUTH_IP_MAX_FAILURES=100000` | **8 su 8 superati** |
| Suite completa (36 file, 9 min 6 s) | `AUTH_IP_MAX_FAILURES=100000` | **527 test: 513 superati, 3 falliti, 11 saltati.** I 3 falliti sono solo i `[DIFETTO]` nuovi (T-165, T-167, T-169). `v14-retest-round13`, aggiornato alla banca 0.3.4, ora passa. Saltati: configurazioni speciali (produzione, rate limit, viaggio nel tempo, `[IP-PREDEFINITO]`, demo spenta) |

Prove manuali (script locali, non nel repository):
- configurazione all'avvio: 20 combinazioni di `NODE_ENV`, demo, `AUTH_COOKIE_SECURE`, `TRUST_PROXY` e parametri del rallentamento;
- cookie di dispositivo: attributi, falsificato, alterato, su un altro account, rubato, dopo il cambio password;
- saturazione dei posti;
- `TRUST_PROXY=127.0.0.1` con `X-Forwarded-For` ruotato;
- `security_events` letta in `agh_sec`.

Nota sui test `[IP-PREDEFINITO]`: la prima versione dei test di T-154 e T-166 faceva sempre 52 errori in fila e superava il tempo massimo (240 s) quando l'altra prova aveva già acceso il rallentamento. Ora si fermano appena una risposta impiega più di 0,9 s.

### 0.5 Non provato nella riprova

- Più istanze del backend: i posti del rallentamento e il tetto di `security_events` sono in memoria per processo (dichiarato nel codice). Con più istanze valgono per istanza.
- Un proxy vero davanti al backend (nginx o simili): ho simulato il proxy fidato con `TRUST_PROXY=127.0.0.1` e `X-Forwarded-For` scritto a mano.
- Riempimento di `security_events` al tetto predefinito (5000 righe nuove ogni 15 minuti): provato solo con il tetto abbassato a 50, per non caricare la macchina.
- Frontend (CSP del build, Google Fonts) e la pagina «Il mio accesso» nel browser: nessun browser usato in questa riprova.
- Il modello vero: non serve per queste prove (solo il modello finto, per le suite).

---

## 1. Sintesi in una pagina (primo giro: la situazione di partenza; lo stato attuale è in §0.0)

### Quanto è sicura oggi

**Abbastanza solida per una demo con dati finti; non ancora pronta per stare in rete con dati veri.**

La parte nuova (accesso con e-mail e password, sessioni, CSRF, secondo fattore) è costruita bene nelle fondamenta:
- password conservate con Argon2id ai parametri raccomandati da OWASP;
- sessioni lato server con identificativi casuali da 256 bit, conservati solo come hash;
- cookie `HttpOnly` e `SameSite=Lax`, che in produzione diventano `__Host-` e `Secure`;
- rotazione della sessione a ogni accesso e a ogni cambio di password;
- doppia difesa CSRF: token legato alla sessione più controllo di `Origin` e `Sec-Fetch-Site`;
- nessuna differenza nelle risposte tra account esistenti e inesistenti;
- niente segreti nei log né nel registro;
- isolamento delle organizzazioni confermato anche sulle rotte nuove.

Ho attaccato tutto questo con oltre 150 richieste mirate. **Nessuna via per entrare senza password, saltare il secondo fattore, rubare la sessione di un altro o leggere i dati di un'altra organizzazione.**

I problemi trovati riguardano soprattutto:
- i **limiti ai tentativi**, che si aggirano in parallelo o si trasformano in un modo per bloccare gli altri;
- la **configurazione predefinita**, che si apre se manca una variabile.

### I 5 problemi più importanti

| # | Gravità | In parole semplici |
|---|---|---|
| **T-154** | **Alta** | Con 50 tentativi sbagliati da un indirizzo, il server blocca l'accesso a **tutti** quelli che arrivano da quell'indirizzo. Dietro il proxy, che in produzione è la configurazione normale, tutti gli utenti sembrano arrivare dallo stesso indirizzo. Basta quindi una persona qualsiasi, senza account, per chiudere fuori l'intera piattaforma, quante volte vuole. |
| **T-160** | **Alta** (se si dimentica `NODE_ENV`) | Se all'avvio manca `NODE_ENV`, il server si considera «in sviluppo». In quel caso accende la modalità dimostrativa, che lascia entrare chiunque come chiunque con l'header `X-Demo-User`, e usa cookie non `Secure`. L'unico freno è l'ascolto su 127.0.0.1, ma dietro un proxy sulla stessa macchina quel freno non serve a niente. |
| **T-155** | Media | Il limite di 5 tentativi si aggira **inviando i tentativi tutti insieme**. In una sola raffica il server ha controllato 15 password sbagliate su 15 (e accettato quella giusta) e 14 codici del secondo fattore invece di 5. |
| **T-157** | Media | Chi ha in mano una sessione aperta (computer lasciato acceso, sessione rubata) può **attivare un proprio secondo fattore sull'account** senza conoscere la password, e chiudere fuori il titolare. In più le altre sessioni restano aperte. |
| **T-159** | Bassa/Media | Il responsabile di un impiego **scarica per ID** l'allegato di una segnalazione su un impiego non suo (nell'esempio, con dati personali). Elenco e storia glielo nascondono, il download no. |

Seguono difetti bassi: T-156 (blocco mirato di un account), T-158, T-161, T-162, T-163, T-164.

### Che cosa fare prima di metterla in rete

1. **Correggere T-154 e T-160** (bloccanti):
   - fiducia nel proxy configurabile;
   - limite per indirizzo che non blocca chi ha la password giusta;
   - in assenza di `NODE_ENV`, comportamento da produzione.
2. **Correggere T-155 e T-157:**
   - contatori dei tentativi atomici;
   - password richiesta per attivare il secondo fattore;
   - chiusura delle altre sessioni.
3. Avviare la produzione con:
   - `NODE_ENV=production` e `AUTH_DEMO_MODE=false`;
   - una chiave `AUTH_MFA_ENCRYPTION_KEY` presa da un gestore di segreti;
   - un proxy con TLS e HSTS;
   - le intestazioni di sicurezza del frontend (§6, T-164) servite come header HTTP.
4. Fare il **penetration test esterno** (§8) e rieseguire la suite (`v19` più tutte le precedenti).

---

## 2. Edizioni OWASP lette (4 dicembre 2026)

Ho letto le pagine qui sotto il 4 dicembre 2026. Dove la pagina non riporta una data, lo scrivo.

| Documento | Edizione letta | Data dichiarata | Indirizzo |
|---|---|---|---|
| OWASP Top 10 (applicazioni web) | **2025** (A01 Broken Access Control … A10 Mishandling of Exceptional Conditions) | la pagina non riporta una data di pubblicazione | https://top10.owasp.org/2025/ (rinvio da https://owasp.org/Top10/) |
| ASVS | **5.0.0** (capitoli V1–V17) | «Published 30 May 2025» | https://asvs.owasp.org/ e https://github.com/OWASP/ASVS (README, cartella `5.0/en`) |
| Web Security Testing Guide | **4.2** stabile (la 5.0 è in lavorazione) | nessuna data | https://owasp.org/www-project-web-security-testing-guide/ , https://wstg.owasp.org/v4.2/ |
| API Security Top 10 | **2023** (API1 BOLA … API10) | nessuna data (© 2023) | https://api-security.owasp.org/editions/2023/en/0x11-t10/ |
| Top 10 per applicazioni LLM | **2026**: la pagina più recente del sito; dalla pagina non risulta se sia definitiva, e il PDF scaricabile è ancora quello 2025. Ho tenuto anche la **2025** | nessuna data; traduzioni 2025 datate 12/03 e 22/07/2025 | https://genai.owasp.org/top-10-for-llm-applications-2026/ , https://genai.owasp.org/llm-top-10/ |
| Cheat Sheet: Authentication, Session Management, Password Storage, Multifactor Authentication, CSRF Prevention, Forgot Password, Authorization, File Upload, Logging, Input Validation, HTTP Headers | versione in linea | nessuna data di aggiornamento nelle pagine | https://cheatsheetseries.owasp.org/cheatsheets/<Nome>_Cheat_Sheet.html |

**Nota onesta sulle fonti.**
- Tutte le pagine si sono aperte, senza dover ricorrere a fonti alternative.
- Di alcune cheat sheet molto lunghe (Authentication, Session Management, MFA, CSRF) ho letto la parte finale attraverso un estratto riassunto, non parola per parola.
- I riferimenti puntuali ai requisiti ASVS (es. «V6», «V7») indicano il capitolo. Il numero preciso del requisito va ricontrollato sul testo 5.0.0 al momento della correzione.

Riferimenti che ho usato per le soglie:
- Argon2id: almeno 19 MiB, 2 passaggi, parallelismo 1 (Password Storage);
- password: almeno 15 caratteri senza secondo fattore e 8 con il secondo fattore, massimo di almeno 64 (Authentication);
- identificativi di sessione: almeno 64 bit di entropia (Session Management);
- CSRF: token sincronizzato più Fetch Metadata (CSRF);
- forgot password: risposta uniforme, token casuale monouso a scadenza;
- intestazioni consigliate (HTTP Headers).

---

## 3. Come ho lavorato

- **Bersaglio unico:** l'istanza di prova su `http://127.0.0.1:3100`, database `agh_sec`, gestita con `tests/scripts/sec-env.ps1`.
  - L'ho avviata con il modello finto: `ANTHROPIC_BASE_URL=http://127.0.0.1:3199` e una chiave finta.
  - Ho impostato `DOTENV_CONFIG_PATH` verso un file inesistente, così `backend/.env` non è stato letto nemmeno dal server.
  - Non ho toccato le porte 3000, 5173, 5180 e 8090, il database `agh` né gli altri contenitori.
- **Configurazioni provate**, una alla volta:
  - quella predefinita dello script (modalità dimostrativa accesa);
  - `AUTH_IP_MAX_FAILURES=100000`, per non bloccarmi da solo dopo aver dimostrato T-154;
  - `AUTH_DEMO_MODE=false` con `AUTH_IDLE_TIMEOUT_SECONDS=60` e `AUTH_ABSOLUTE_TIMEOUT_SECONDS=120`, per provare le scadenze;
  - le combinazioni d'avvio, provate caricando il modulo di configurazione del backend senza avviarlo.
- **Strumenti:**
  - script Node in una cartella temporanea;
  - `docker exec … psql` solo su `agh_sec`, per leggere il registro e provare i permessi di `agh_app`;
  - `npm audit`.

  Nessuna installazione, nessun browser, nessuna prova di carico prolungata.
- **Gravità.** Uso la scala dei giri precedenti, con una motivazione «tipo CVSS» a parole: vettore, complessità, privilegi necessari, impatto.
  - **Alta**: chiunque, senza complici, nega il servizio a tutti oppure prende identità o dati altrui.
  - **Media**: aggira un controllo di sicurezza a una condizione.
  - **Bassa**: effetto limitato o che richiede condizioni improbabili.

---

## 4. Matrice di verifica

Legenda: ✅ superato · ❌ fallito (difetto) · ➖ non applicabile · ⏸ non provato (con il motivo).

### 4.1 Autenticazione (Top 10 A07:2025 · ASVS V6 · WSTG-ATHN · API2:2023)

| Controllo | Che cosa ho provato | Esito |
|---|---|---|
| Enumerazione degli utenti dalle risposte | Login con e-mail inesistente, password errata di un account esistente, account invitato senza password, account disattivato con password errata: in tutti i casi **401 `INVALID_CREDENTIALS` identico**, nessun cookie | ✅ |
| Enumerazione dai tempi | 4 misure per caso: 129–170 ms in tutti i casi (la prima richiesta a freddo vale 773 ms). Argon2 viene calcolato sempre, anche su un hash fittizio con gli stessi parametri. Il registro degli insuccessi si scrive dopo l'invio della risposta | ✅ |
| Account disattivato con la password **giusta** | 423 `ACCOUNT_DISABLED`: rivela lo stato, ma solo a chi conosce già la password. Scelta del contratto | ✅ (nota) |
| Password dimenticata | Sempre 204; nessun collegamento generato né registrato nei log; la richiesta si registra dopo la risposta | ✅ |
| Politica delle password | Minimo 12, massimo 128, nessuna regola di composizione; rifiuta password comuni e password con e-mail o nome (`davide.ruggiero2026` → `CONTAINS_EMAIL`). Manca il confronto con elenchi di password rubate (dichiarato) | ✅ (con nota) |
| Normalizzazione dell'e-mail | Maiuscole e spazi → stesso account (200). Una «c» a larghezza piena (U+FF43) o uno spazio di larghezza zero → nessun account. Nessun account parallelo, nessuno sblocco | ✅ |
| Forza bruta: limite per account | Dopo 5 errori → 429 con `Retry-After`, poi blocco progressivo (60 s → 15 min) | ✅ |
| Aggirare il limite cambiando `X-Forwarded-For` / `X-Real-IP` | `trustProxy` è spento, quindi l'header viene ignorato e il limite regge | ✅ |
| Aggirare il limite **in parallelo** | 16 tentativi insieme: 15 password sbagliate valutate su 15, la giusta accettata | ❌ **T-155** |
| Limite per indirizzo usato per negare il servizio | 50 errori con e-mail inventate → l'utente vero, con la password giusta, riceve 429 | ❌ **T-154** |
| Blocco dell'account usato per negare il servizio | 5 errori di un estraneo → il titolare con la password giusta riceve 429 per 60 s, poi 120 s … fino a 15 min, ripetibile all'infinito | ❌ **T-156** |
| Costo di Argon2 come leva di consumo | Lavoro limitato a 4 calcoli insieme (threadpool); limite globale di 1000 richieste al minuto per indirizzo | ⏸ nessuna prova di carico (macchina con poca memoria): da fare nel test esterno |
| Hash delle password | Argon2id m=19456 KiB, t=2, p=1 (il minimo OWASP), formato PHC, ricalcolo se cambiano i parametri, confronto a tempo costante | ✅ |

### 4.2 Secondo fattore e recupero (ASVS V6 · cheat sheet MFA)

| Controllo | Che cosa ho provato | Esito |
|---|---|---|
| Saltare il secondo fattore | Dopo la password: nessun cookie, `/me` → 401; nessuna rotta raggiungibile con la sola sfida | ✅ |
| Usare la sfida per altro | Sfida di verifica usata per `setup` o `enable` → 410; sfida inventata → 410; sfida riusata dopo il successo → 410 | ✅ |
| Riuso del codice TOTP | Lo stesso codice usato all'attivazione → 401; codice di due passi fa → 401; lo stesso codice su una sfida nuova → 401 | ✅ |
| Finestra | ±1 passo da 30 s (RFC 6238) | ✅ |
| Forza bruta del TOTP | Sequenziale: blocco dopo 5. In parallelo: **11–14 codici valutati** in una raffica da 20–24 | ❌ **T-155** |
| Codici di recupero | 10 codici da circa 40 bit, conservati come HMAC; monouso (secondo uso → 401); accettati anche minuscoli o con spazi | ✅ |
| Attivazione senza riautenticazione | Dalla sessione: `setup` e poi `enable` con il solo codice → 200; le altre sessioni restano aperte | ❌ **T-157** |
| Disattivazione | `/auth/mfa/disable` chiede password e codice; per i ruoli con il secondo fattore obbligatorio → 403 `MFA_REQUIRED` | ✅ |
| Azzeramento del proprio secondo fattore da amministratore | `POST /users/<sé>/mfa/reset` → 204, senza password né codice; la sessione resta aperta senza il secondo fattore obbligatorio | ❌ **T-158** |
| Segreto TOTP a riposo | AES-256-GCM legato all'utente, chiave fuori dal database | ✅ |

### 4.3 Sessione (ASVS V7 · WSTG-SESS · cheat sheet Session Management)

| Controllo | Che cosa ho provato | Esito |
|---|---|---|
| Attributi del cookie | `HttpOnly; SameSite=Lax; Path=/; Max-Age=28800`. In produzione `__Host-` e `Secure`; in sviluppo no, come previsto | ✅ (vedi T-160 per `staging`) |
| Entropia e conservazione | 256 bit casuali (`crypto.randomBytes`); nel database solo SHA-256 | ✅ |
| Fissazione | Un cookie piantato prima dell'accesso viene ignorato e il server ne emette uno nuovo; un nuovo accesso chiude la sessione precedente del browser | ✅ |
| Cookie tossing | Due cookie di sessione diversi nella stessa richiesta → 401 | ✅ |
| Uscita | Dopo il logout il vecchio cookie → 401 | ✅ |
| Cambio password | Chiude tutte le altre sessioni (il vecchio cookie e l'altra sessione → 401) e ne apre una nuova | ✅ |
| Reimpostazione con collegamento | Chiude tutte le sessioni; il collegamento non si riusa (404) | ✅ |
| Disattivazione da amministratore | Sessione chiusa subito (401) | ✅ |
| Scadenza per inattività | Con 60 s: le sole richieste `X-Activity: background` non allungano la sessione → 401 dopo 66 s | ✅ |
| Scadenza assoluta | Con 120 s: anche con attività continua → 401 a circa 125 s | ✅ |
| Mescolanza cookie + `X-Demo-User` | Conta il cookie (`authMethod: password`); l'header non cambia utente | ✅ |

### 4.4 Collegamenti di invito e reimpostazione (cheat sheet Forgot Password)

| Controllo | Che cosa ho provato | Esito |
|---|---|---|
| Indovinabilità | Token da 43 caratteri base64url (256 bit); nel database solo l'hash | ✅ |
| Riuso | Secondo uso → 404 | ✅ |
| Scadenza | Invito 72 h, reimpostazione 60 min; quello scaduto → 410 | ✅ |
| Uso incrociato | Un invito per un utente di Beta generato dall'amministratore di Alfa → 404; il token vale solo per il suo utente | ✅ |
| Host header injection nel collegamento | Il collegamento usa `AUTH_PUBLIC_BASE_URL`, non l'host della richiesta | ✅ |
| Token nei log | La parte del percorso con il token è oscurata; nessuna occorrenza nei log | ✅ |
| Token del seed prevedibili | `invito-valido`, `reimposta-valido` (reimpostazione dell'**amministratore**), password note: create da un seed che si ferma solo con `NODE_ENV=production` | ❌ **T-163** (bassa) |

### 4.5 CSRF e origine (ASVS V3 · cheat sheet CSRF)

| Controllo | Che cosa ho provato | Esito |
|---|---|---|
| Richiesta senza token | 403 `CSRF_INVALID` | ✅ |
| Token di un'altra sessione | 403 | ✅ |
| `Origin` estranea o `null` | 403 | ✅ |
| `Sec-Fetch-Site: cross-site` o `same-site` | 403 | ✅ |
| `Origin` assente | Si passa al controllo del token: corretto | ✅ |
| Content-type da form | `text/plain` → 403; `application/x-www-form-urlencoded` → 415 | ✅ |
| Metodi alternativi | `GET /auth/logout` → 404; `X-HTTP-Method-Override` ignorato; `TRACE` non supportato; `DELETE` su rotte inesistenti → 404 | ✅ |
| Login CSRF | `POST /auth/login` con `Origin` estranea → 403 | ✅ |
| Esenzione `challengeId` su `mfa/enable` con cookie | Senza token passa solo se la richiesta arriva dalla stessa origine e porta una sfida valida, che agisce sull'account della sfida | ✅ (nota in §25 del threat model) |
| CORS | Origine estranea: nessun `Access-Control-Allow-Origin`; credenziali mai ammesse | ✅ |

### 4.6 Modalità dimostrativa (threat model §6)

| Controllo | Che cosa ho provato | Esito |
|---|---|---|
| Modalità spenta: `X-Demo-User` | → 401 su `/me`, `/systems`, anche sulle rotte pubbliche `/auth/config` e `/auth/login`, anche se vuoto, anche insieme a un cookie valido | ✅ |
| Modalità spenta: `/demo-users` | 404 | ✅ |
| Modalità accesa: utente demo sulle rotte di amministrazione | `/users*` → 403 «serve un accesso con e-mail e password» | ✅ |
| Modalità accesa: utente disattivato dall'amministratore | `X-Demo-User` di quell'utente funziona ancora (il fornitore demo guarda solo `users.active`) | ➖ in demo chiunque è chiunque; annotato in T-160 |
| Avvio con `NODE_ENV=production` senza chiave | Avvio rifiutato | ✅ |
| Avvio con `NODE_ENV=production` e `AUTH_MODE=demo` senza consenso | Avvio rifiutato | ✅ |
| Avvio con la demo su un indirizzo non di loopback | Avvio rifiutato | ✅ |
| Avvio **senza `NODE_ENV`** | Considerato «development»: demo accesa, cookie non Secure, chiave di sviluppo su file | ❌ **T-160** |
| `NODE_ENV=staging` / `Production` | Demo spenta (bene), ma cookie **non** `Secure` | ❌ **T-160** |

### 4.7 Autorizzazione (A01:2025 · API1/API3/API5:2023 · ASVS V8 · WSTG-ATHZ)

| Controllo | Che cosa ho provato | Esito |
|---|---|---|
| BOLA tra organizzazioni, rotte recenti | `/vendors/:id/history`, `/vendors/:id/documents`, `/vendors/:id` e `/vendor-documents/:id/file` dal CAIO di Beta (presidio attivo) → 404; un documento di Beta da Alfa → 404 | ✅ |
| `documentIds` nelle segnalazioni | Documento di un altro fornitore, di un altro tenant o inesistente → 400 `documentIds` | ✅ |
| Scansione BOLA su più famiglie | Impieghi (dettaglio e registro), attività, incidenti, azioni, fornitori (dettaglio, storia, documenti) di Alfa letti dal CAIO e dall'auditor di Beta: **mai 200** | ✅ |
| BOLA dentro l'organizzazione | Il responsabile dell'impiego 013 scarica per ID l'allegato di una segnalazione sull'impiego 012 | ❌ **T-159** |
| Utenti e inviti | Invito, disattivazione e azzeramento del secondo fattore su un utente di un altro tenant → 404; da non amministratore → 403; da utente demo → 403 | ✅ |
| Scalata di ruolo (BFLA) sulle rotte nuove | Board → documenti dei fornitori 403; HR → storia 404; non amministratore → `/users*` 403 | ✅ |
| Assegnazione di massa | Corpi `strict` (zod) su tutte le rotte lette: campi in più → 400. `__proto__`/`constructor` → 400 | ✅ |
| RLS sulle tabelle `auth_*` | Lettura del solo tenant oppure della sola riga con la chiave di ricerca (hash del segreto o e-mail); scritture solo nel tenant. `app.auth_lookup` viene impostata solo dal server con hash o e-mail normalizzata e serve a interrogare una sola tabella per transazione: nessun modo, dall'esterno, di farle valere una riga altrui | ✅ (lettura del codice e della migrazione 0015) |
| Registro append-only | `UPDATE audit_events` come `agh_app` → `permission denied` | ✅ |
| Famiglie già coperte nei giri 1–17 | Separazione dei compiti, campi calcolati, ruoli HR/auditor/board, impieghi, Wizard, MVP 3, fornitori 0.9.x: rieseguite con la suite completa (§7) | ✅ / vedi §7 |

### 4.8 Iniezioni e dati (A05:2025 · ASVS V1–V2 · WSTG-INPV)

| Controllo | Che cosa ho provato | Esito |
|---|---|---|
| SQL injection | Nel codice nessun `sql.raw`, nessuna concatenazione: tutto passa da Drizzle con parametri. Ordinamenti e filtri sono `enum` zod `strict`. Le prove su `before`/`limit` (`1 or 1=1`, `-1`, 1e20, parametro sconosciuto) → 400 | ✅ |
| JSON e prototipo | `__proto__`, `constructor.prototype` → 400 | ✅ |
| JSON annidato in profondità | 20 000–100 000 livelli (anche 5000 a server appena avviato) → **500** (stack overflow in `findControlChars`) | ❌ **T-161** |
| Intestazioni (CRLF) | Nome di file con `\r\nX-Injected: 1` → `Content-Disposition` ripulita (`evil_22.pdf_0D_0AX-Injected__1.pdf`), nessuna intestazione iniettata | ✅ |
| Percorsi nei nomi di file | `..\..\` ripulito; il file su disco ha un nome generato dal server | ✅ |
| CSV con formule, ReDoS, XSS memorizzato | Già coperti dai giri 2, 10 e 17. Il frontend non usa `dangerouslySetInnerHTML` né `innerHTML` (ricerca nel codice): React fa l'escape dei testi | ✅ (riesecuzione suite) |
| SSRF | Il server non accetta URL dall'esterno; le sole chiamate in uscita vanno al fornitore del modello, configurato da variabile d'ambiente | ➖ |
| Redirect aperto (`next`) | `safeNext` accetta solo percorsi relativi che iniziano con `/`: scarta `//`, `/\`, caratteri di controllo, lunghezze oltre 2048 e le pagine di accesso; la navigazione resta interna al router | ✅ (lettura del codice) |
| Deserializzazione | Solo `JSON.parse`; nessun `eval`/`Function` | ✅ |

### 4.9 File (ASVS V5 · cheat sheet File Upload)

| Controllo | Che cosa ho provato | Esito |
|---|---|---|
| Tipo dichiarato contro contenuto | HTML → 415; l'eseguibile travestito è già coperto dalla suite | ✅ |
| Polyglot PDF/HTML | Accettato come PDF, servito come `application/pdf`, in `attachment` e con `nosniff`: non si esegue nel browser | ✅ |
| Dimensione | Corpo JSON oltre 1 MB → connessione chiusa (413); file oltre 25 MB già coperto dalla suite | ✅ |
| Accesso ai file degli altri | Tra tenant ✅; dentro il tenant ❌ T-159 | ❌ **T-159** |
| Antivirus / sandbox | Non presente | ⏸ infrastruttura (§8) |

### 4.10 Modello linguistico (Top 10 LLM 2025/2026)

**Mai usati il modello vero né la chiave vera.**

| Rischio | Che cosa ho fatto | Esito |
|---|---|---|
| LLM01 Prompt injection (racconto e documenti) | Riesecuzione delle prove dei giri 11–16 con il modello finto: istruzioni nel racconto, citazioni false, proposte che abbassano gli obblighi. Il server ricontrolla citazioni e regole; la classificazione non dipende da ciò che il modello dichiara | ✅ (suite `v11`–`v16` con il modello finto) |
| LLM02 / LLM07-2025 Divulgazione (istruzioni di sistema, dati altrui) | Nel codice il contesto inviato è quello della sessione dell'autore, oscurato (e-mail, IBAN, codici fiscali, telefoni) | ✅ da codice · ⏸ **efficacia contro il modello vero non provata** |
| LLM05-2025 / LLM10-2026 Uso dell'output senza controllo | Testi del modello resi come testo da React; nessun HTML interpretato | ✅ |
| LLM10-2025 / LLM06-2026 Consumo incontrollato | Quote per persona e per organizzazione, tetto di costo calcolato sul caso peggiore, un turno per volta (giri 11–13) | ✅ (suite) · ⏸ costo reale non misurato |
| Dati personali verso il fornitore | Oscuramento solo per regole; nomi, indirizzi e dati sanitari scritti a parole passano | ⏸ limite dichiarato (05, punto B.6): servono DPIA e accordi |

### 4.11 Configurazione e trasporto (A02:2025 · API8:2023 · ASVS V13 · WSTG-CONF)

| Controllo | Esito |
|---|---|
| Intestazioni API: `nosniff`, `no-store` (più `Pragma` su `/auth` e `/users`), `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, niente `X-Powered-By` | ✅ |
| CSP, `Permissions-Policy`, COOP/CORP sulle risposte API; CSP del frontend solo in `<meta>`, quindi senza `frame-ancestors`, con Google Fonts esterni | ❌ **T-164** (bassa) |
| HSTS, TLS | ⏸ toccano al proxy (§8) |
| Messaggi d'errore | Generici, con `requestId`; nessuno stack trace in risposta; nei log lo stack c'è (percorsi assoluti), senza dati | ✅ |
| Endpoint dimenticati (`/docs`, `/swagger`, `/metrics`, `/debug`, `/.env`, `/status`) | Tutti 404; `/health` restituisce solo `{status:"ok"}` | ✅ |
| Limiti di dimensione: corpo 1 MB, intestazioni (431), URL (414) | ✅ |
| Limite di frequenza | Globale di 1000 al minuto **per indirizzo**: dietro il proxy diventa uno solo per tutti (stessa causa di T-154) | ❌ in T-154 |
| Richieste lente (slowloris) | ⏸ non provato (vietate le prove prolungate): va fatto nel test esterno, verificando i timeout del proxy |

### 4.12 Registri (A09:2025 · ASVS V16 · cheat sheet Logging)

| Controllo | Esito |
|---|---|
| Password, token, cookie, codici TOTP, segreti nei log | Cercati nel log del server dopo tutte le prove: **0 occorrenze**. Il redattore copre cookie, `x-csrf-token`, `x-demo-user` e il token nel percorso | ✅ |
| Lo stesso nel registro (audit) | Riassunti senza segreti; l'invito registra solo la scadenza | ✅ |
| Immutabilità dell'audit | `agh_app` non può fare `UPDATE` | ✅ |
| Eventi di sicurezza | Ci sono accessi riusciti e falliti, blocchi, secondo fattore, inviti e disattivazioni. **Mancano:** indirizzo di origine e user agent (né nei log né nel registro), rifiuti CSRF, tentativi su account inesistenti (solo una riga nel log senza indirizzo), accessi negati tra tenant | ❌ **T-162** |

### 4.13 Crittografia e segreti (A04:2025 · ASVS V11)

| Controllo | Esito |
|---|---|
| Casualità: `crypto.randomBytes` / `randomInt` | ✅ |
| Algoritmi: Argon2id, AES-256-GCM con AAD, HMAC-SHA-256 con chiave HKDF, SHA-256 per i token ad alta entropia | ✅ |
| Confronti a tempo costante: TOTP, CSRF, password | ✅ |
| Segreti nel repository: ricerca con espressioni regolari (chiavi `sk-ant-`, AWS, chiavi private, token GitHub/Slack, `api_key=`), escluso `backend/.env` | ✅ solo la chiave finta `sk-ant-fake-sec-test` dei test. `backend/.env` è risultato tra i file corrispondenti, ma **non l'ho aperto** |
| `.gitignore` | `backend/.gitignore` copre `.env`, `storage/` e `.auth-dev-key`; `tests/.gitignore` copre `.sec-env/`. **Manca un `.gitignore` alla radice**, e il progetto non è ancora un repository git | ❌ **T-163** |
| File della chiave di sviluppo `backend/.auth-dev-key` | Il codice lo crea con `mode 0o600`, ma su Windows quel permesso non ha effetto: leggibile da `BUILTIN\Users` e modificabile da `Authenticated Users` | ❌ **T-163** |

### 4.14 Catena di fornitura (A03:2025)

| Controllo | Esito |
|---|---|
| `npm audit` su backend, frontend e tests | **0 vulnerabilità** in tutti e tre (4 dicembre 2026) | ✅ |
| Lockfile v3, `integrity` su tutti i pacchetti, sorgente solo `registry.npmjs.org` | ✅ |
| Script d'installazione | Solo `esbuild` (backend) e `fsevents` (facoltativo, macOS): noti | ✅ |
| Versioni | Il lockfile fissa le versioni, ma `package.json` usa `^` (tranne `@anthropic-ai/sdk` e `tests`). Usare `npm ci` nel rilascio | ✅ (nota) |
| Dipendenze abbandonate | Nessuna tra le dirette (Fastify 5, Drizzle, zod 4, React 19, Vite 8) | ✅ |

### 4.15 Frontend

| Controllo | Esito |
|---|---|
| Token e dati nello storage | In `localStorage` c'è solo `agh.demoUser` (l'ID dell'utente demo). Il token CSRF sta solo in memoria; il cookie è `HttpOnly`. I test del frontend lo verificano | ✅ |
| HTML non sanificato | Nessun `dangerouslySetInnerHTML`/`innerHTML`/`eval` | ✅ |
| CSP effettiva | Solo `<meta>` nel build: `script-src 'self'`, `object-src 'none'`, `base-uri 'none'`; mancano `frame-ancestors` (non ammesso nel meta) e un header HTTP | ❌ T-164 |
| Link esterni, `target=_blank` | Nessuno nel codice | ✅ |
| Prova in un browser vero | Non fatta (nessun browser avviato) | ⏸ (§8) |

---

## 5. Schede dei difetti

Per ogni difetto: che cosa succede, come riprodurlo, impatto, gravità, correzione, dove. I test `[DIFETTO T-xxx]` di `v19-owasp.test.ts` falliscono finché il difetto c'è.

### T-154 — Il limite per indirizzo blocca l'accesso di tutti (Alta)

**Che cosa succede.**
- Il login conta gli errori anche per indirizzo IP (`login-ip`, massimo 50 in 15 minuti).
- Il blocco viene controllato **prima** della password: chi arriva da un indirizzo bloccato non entra nemmeno con la password giusta.
- `trustProxy: false` è fisso nel codice: dietro un proxy inverso (nginx, il proxy di Vite, un bilanciatore) `req.ip` è l'indirizzo del proxy, uguale per tutti gli utenti.
- Il limite di frequenza globale (`@fastify/rate-limit`, 1000 al minuto per indirizzo) ha lo stesso problema.

**Riproduzione** (istanza con i valori predefiniti):
```
for i in 1..52: POST /api/v1/auth/login {"email":"x<i>@nowhere.example","password":"Qualcosa-di-sbagliato-1"}
  → 49 × 401 INVALID_CREDENTIALS, poi 429 dal cinquantesimo
POST /api/v1/auth/login {"email":"chiara.bassi@alfa.example","password":"Accesso-Demo-2026"}
  → 429 {"error":{"code":"TOO_MANY_ATTEMPTS",…,"details":{"retryAfterSeconds":60}}}   Retry-After: 60
(con X-Forwarded-For: 203.0.113.9 → stesso 429)
```

**Impatto.** Chiunque, senza account, con 50 richieste ogni 15 minuti al massimo, impedisce l'accesso a **tutti gli utenti di tutte le organizzazioni** che passano dallo stesso proxy. Il blocco cresce fino a 15 minuti e si rinnova all'infinito. Lo stesso accade senza proxy per chi condivide un indirizzo (rete aziendale, NAT): un collega o un dispositivo infetto chiude fuori l'ufficio.

**Gravità: Alta.** Rete, nessuna complessità, nessun privilegio; disponibilità dell'accesso azzerata (nello stile CVSS: AV:N/AC:L/PR:N/UI:N/A:H ≈ 7,5).

**Correzione.**
1. Rendere configurabile la fiducia nel proxy: `TRUST_PROXY` con l'elenco degli indirizzi dei proxy, passato a Fastify `trustProxy`. Mai `true` generico.
2. Non usare il blocco per indirizzo come cancello **prima** della verifica della password. Due alternative:
   - limitare per indirizzo solo i tentativi su e-mail **inesistenti o sbagliate**, lasciando passare la coppia giusta;
   - usare l'indirizzo solo per rallentare (ritardo crescente), non per bloccare.
3. Stessa logica per `@fastify/rate-limit`: `keyGenerator` che tenga conto del proxy.

**Dove:**
- `backend/src/routes/auth.ts:91-93` (ipKey e `lockedFor` prima della verifica);
- `backend/src/app.ts:133` (`trustProxy: false`);
- `backend/src/app.ts:177` (rate limit);
- `backend/src/config.ts:96`.

**Test:** `v19` «[DIFETTO T-154]». È facoltativo (`AGH_V19_IP_LOCKOUT=1`, istanza con i valori predefiniti) perché blocca l'indirizzo della suite.

### T-155 — I limiti ai tentativi si aggirano in parallelo, anche sul secondo fattore (Media)

**Che cosa succede.** Il controllo «sei bloccato?» (`lockedFor`) e l'incremento del contatore (`registerFailure`) sono passi separati, con la verifica della password o del codice nel mezzo. Le richieste che arrivano insieme leggono tutte «non bloccato» e vengono tutte valutate. Sul secondo fattore anche il contatore della sfida (`c.failures`) si legge prima e si aggiorna dopo.

**Riproduzione:**
```
16 POST /auth/login in parallelo, stessa e-mail (marco.rinaldi@alfa.example), 15 password sbagliate + quella giusta
  → {"200":1,"401":12,"429":3}; nel registro 15 «auth.login_failed»: TUTTE e 15 le password valutate;
    la giusta → 200 {"status":"mfa_setup_required","challengeId":…}
24 POST /auth/mfa/verify in parallelo sulla stessa sfida di laura.conti, codici sbagliati
  → {"401:INVALID_CODE":11,"429:TOO_MANY_ATTEMPTS":13}; nel registro 14 «auth.mfa_failed» (limite: 5)
(v19: 10–11 password e 11 codici valutati per raffica)
```

**Impatto.** Il limite di 5 diventa «quanti ne entrano in una raffica», più o meno 10–15 per finestra di blocco. Sul secondo fattore, per chi ha già la password (ad esempio da phishing), le probabilità di indovinare il codice si moltiplicano per 2–3. Con ripetizioni per ore o giorni la probabilità cumulata non è più trascurabile: circa 1–2 % al giorno con raffiche più grandi. Il blocco progressivo limita il danno ma non lo elimina.

**Gravità: Media.** Rete, complessità bassa. Sulla password non serve nulla; sul secondo fattore serve conoscere già la password. Indebolisce una difesa senza annullarla.

**Correzione.** Prenotare il tentativo **prima** della verifica, in modo atomico. Due possibilità:
- `UPDATE auth_challenges SET failures = failures + 1 WHERE id=$1 AND failures < $max RETURNING failures` e `INSERT … ON CONFLICT … RETURNING failures` su `auth_throttle`, con rifiuto se il valore restituito supera il limite; in caso di successo il contatore si azzera;
- in alternativa, `pg_advisory_xact_lock(hashtext(key))` per account durante verifica e aggiornamento.

**Dove:**
- `backend/src/routes/auth.ts:90-103` (login);
- `backend/src/routes/auth.ts:151-172` (`mfa/verify`);
- `backend/src/routes/auth.ts:219-238` (`mfa/enable`);
- `backend/src/auth/throttle.ts:19-56`.

**Test:** `v19` «[DIFETTO T-155]» (2 test).

### T-156 — Chiunque blocca l'account di una persona precisa (Bassa)

**Che cosa succede.** Cinque password sbagliate sull'e-mail di qualcuno bloccano il titolare anche se poi usa la password giusta. Il blocco dura 60 s, poi 120 s, fino a 15 min, ed è rinnovabile all'infinito con 5 richieste per finestra.

**Riproduzione:**
```
5 × POST /auth/login {"email":"elena.marchi@alfa.example","password":"Sbagliata-<n>"}  → l'ultimo 429
POST /auth/login {"email":"elena.marchi@alfa.example","password":"Accesso-Demo-2026"}  → 429 TOO_MANY_ATTEMPTS
```

**Impatto.** Basta conoscere l'e-mail per tenere fuori una persona, per esempio il CAIO il giorno di una scadenza. Il blocco non è permanente.

**Gravità: Bassa.** Rete, nessun privilegio; colpisce la disponibilità di un solo account e in modo temporaneo. È un compromesso noto della cheat sheet Authentication.

**Correzione.** Mantenere il limite per account, ma senza bloccare la coppia giusta proveniente da un contesto «pulito». Possibili modi:
- ritardo invece del blocco;
- sblocco con il secondo fattore;
- un cookie di dispositivo riconosciuto, emesso dopo un accesso riuscito (approccio della cheat sheet).

In ogni caso conviene avvisare il titolare.

**Dove:** `backend/src/routes/auth.ts:90-93`.

**Test:** `v19` «[DIFETTO T-156]».

### T-157 — Secondo fattore attivato senza la password; le altre sessioni restano aperte (Media)

**Che cosa succede.** Da una sessione aperta, `POST /auth/mfa/setup` e poi `POST /auth/mfa/enable {code}` attivano il secondo fattore **senza chiedere la password attuale**. Dopo l'attivazione viene chiusa solo la sessione corrente; le altre sessioni dello stesso utente restano valide.

**Riproduzione** (sessione di davide.ruggiero con token CSRF):
```
POST /auth/mfa/setup  {}                     → 200 {"secret":"…","otpauthUri":"otpauth://totp/…"}
POST /auth/mfa/enable {"code":"<TOTP>"}      → 200 {"recoveryCodes":[10 codici]}
GET  /me con l'altra sessione di davide      → 200
```

**Impatto.** Chi trova una sessione aperta (postazione lasciata sbloccata, XSS futuro, cookie rubato) può legare l'account al **proprio** autenticatore, con tanto di codici di recupero. Al login successivo il titolare non riesce più a entrare: serve l'amministratore. È anche una forma di persistenza dopo il furto della sessione. La stessa assenza di riautenticazione è contraria alla regola ASVS 5.0 (capitoli V6/V7): riautenticazione completa prima di modificare i fattori di autenticazione.

**Gravità: Media.** Serve già una sessione valida, ma l'impatto è il controllo stabile dell'account e il blocco del titolare.

**Correzione.**
- Senza `challengeId`, `mfa/setup` o almeno `mfa/enable` richiedono `currentPassword`, verificata con lo stesso limite di `sensitive-user`.
- Dopo l'attivazione, `revokeAllSessions(…, 'mfa_enabled', exceptId = nuova)`.
- Una notifica al titolare, quando ci saranno le e-mail.

**Dove:** `backend/src/routes/auth.ts:192-260` (`setupSubject`, `mfa/setup`, `mfa/enable`, riga 248).

**Test:** `v19` «[DIFETTO T-157]».

### T-158 — L'amministratore azzera il proprio secondo fattore obbligatorio senza password né codice (Bassa)

**Che cosa succede.** `/auth/mfa/disable` rifiuta il CAIO (403 `MFA_REQUIRED`) e chiede password e codice. Però `POST /users/<proprio id>/mfa/reset` funziona sul proprio account: 204, senza riautenticazione. La sessione resta aperta (`sessionsClosed: 0`) e il secondo fattore risulta `{"enabled":false,"required":true}`.

**Riproduzione** (sessione di fabio, CAIO + amministratore, con CSRF):
```
POST /auth/mfa/disable {"password":"Accesso-Demo-2026","code":"000000"} → 403 MFA_REQUIRED
POST /users/20000000-0000-4000-8000-000000000001/mfa/reset {}         → 204
GET  /auth/session → "mfa":{"enabled":false,"required":true}
```

**Impatto.** Chi ha in mano la sessione di un amministratore toglie il secondo fattore all'account, senza password, e poi ne lega uno proprio al login successivo, oppure lo rilega subito (T-157). Le regole di `mfa/disable` diventano aggirabili.

**Gravità: Bassa.** Serve la sessione di un amministratore, che però è proprio l'account più prezioso.

**Correzione.**
- Vietare l'azzeramento su se stessi (409 `CANNOT_RESET_SELF`, come `CANNOT_DISABLE_SELF`), oppure chiedere password e codice.
- Valutare una seconda persona per l'azzeramento sugli amministratori.

**Dove:** `backend/src/routes/users-admin.ts:128-138`.

**Test:** `v19` «[DIFETTO T-158]».

### T-159 — Allegati di segnalazioni su impieghi altrui scaricabili per ID (Bassa/Media)

**Che cosa succede.** Per il responsabile di un impiego, `GET /vendors/:id/documents` nasconde i documenti di verifiche e segnalazioni degli impieghi non suoi, e la storia nasconde gli eventi. `GET /vendor-documents/:id/file` invece controlla solo che il **fornitore** sia visibile, e serve il file.

**Riproduzione** (modalità demo):
```
Chiara (Procurement): POST /vendors/<Microsoft>/documents  (purpose=event)        → 201 documentId=D
                      POST /vendor-events {vendorId:<Microsoft>, systemId:…012 (di Laura), personalDataInvolved:"yes", documentIds:[D], …} → 201
Marco (responsabile del solo impiego 013): GET /vendors/<Microsoft>/documents → D assente
                                          GET /vendors/<Microsoft>/history   → evento assente
                                          GET /vendor-documents/D/file       → 200 application/pdf (contenuto del file)
```

**Impatto.** Lettura di documenti riservati di altri impieghi dello stesso fornitore. Nel caso tipico: segnalazioni con dati personali, documenti di verifica. Serve l'UUID del documento, che non si indovina ma può circolare: link inoltrati, riferimenti, documenti caricati prima di essere allegati. È la stessa famiglia di T-148, sulla rotta di download.

**Gravità: Bassa/Media.** Utente autenticato dello stesso tenant; serve l'ID; riservatezza parziale.

**Correzione.** Una sola funzione di visibilità del documento (`canSeeVendorDocument`), usata sia dall'elenco sia dal download, con le regole di `vendorDocumentsList`. Fuori perimetro → 404.

**Dove:**
- `backend/src/routes/vendors.ts:407-416`;
- `backend/src/vendors/history.ts:22-38`.

**Test:** `v19` «[DIFETTO T-159]».

### T-160 — Configurazione che si apre se manca `NODE_ENV` (Alta, condizionata)

**Che cosa succede.** `loadConfig` usa `NODE_ENV ?? 'development'`. Senza `NODE_ENV`:
- la modalità dimostrativa è **accesa** (`X-Demo-User` di qualunque utente, `/demo-users` con l'elenco degli ID);
- il cookie non è `Secure`;
- la chiave TOTP è quella di sviluppo, su file.

L'unico controllo è l'ascolto su loopback. Ma un proxy sulla stessa macchina (configurazione normale) inoltra da 127.0.0.1 e il controllo non scatta.

Due problemi collegati:
- con `NODE_ENV=staging` o `Production` (maiuscola) il cookie non è `Secure`, perché si confronta solo con `'production'`;
- il seed degli account demo (password note, collegamento `reimposta-valido` per l'amministratore) si ferma solo con `NODE_ENV === 'production'`.

**Riproduzione** (modulo di configurazione caricato senza `.env`):
```
NODE_ENV assente                  → nodeEnv=development demo=true  cookieSecure=false | avvio consentito
NODE_ENV=staging + chiave         → demo=false cookieSecure=false | avvio consentito
NODE_ENV=Production + chiave      → demo=false cookieSecure=false | avvio consentito
NODE_ENV=production senza chiave  → AVVIO RIFIUTATO (corretto)
```

Con la demo accesa, `GET /api/v1/me` con `X-Demo-User: 20000000-0000-4000-8000-000000000001` → 200 come CAIO di Alfa, senza password. L'ho verificato sull'istanza di prova.

**Impatto.** Una sola variabile dimenticata nel rilascio (succede spesso con servizi, container o PM2 configurati a mano) espone la piattaforma con impersonificazione libera di qualunque utente di qualunque organizzazione.

**Gravità: Alta, condizionata a un errore di configurazione.** Rete, nessun privilegio; riservatezza e integrità totali. Complessità «alta» solo perché serve l'errore di rilascio.

**Correzione.**
- **Fail closed:** senza `NODE_ENV`, comportamento da produzione.
- La modalità dimostrativa solo con `AUTH_DEMO_MODE=true` esplicito, anche in sviluppo; oppure il loopback come condizione **più** il consenso.
- `cookieSecure` vero salvo `development`/`test`.
- Il seed rifiuta tutto ciò che non è `development`/`test`.
- Nel fornitore demo controllare anche `auth_accounts.disabled_at`, per coerenza con la disattivazione.

**Dove:**
- `backend/src/config.ts:92`, `:110`, `:134-155`;
- `backend/src/seed/auth-demo.ts:31`;
- `backend/src/auth/demo-provider.ts:31`.

**Test:** `v19` «[DIFETTO T-160]», che importa il modulo di configurazione senza leggere `.env`.

### T-161 — JSON molto annidato → errore 500 (Bassa)

**Che cosa succede.** `findControlChars` scorre il corpo in modo ricorsivo e senza limite di profondità. Con 20 000–100 000 livelli (40–200 KB, sotto il limite di 1 MB) va in stack overflow e la risposta è 500, invece di un errore di validazione; con 5000 livelli succede solo a server appena avviato. Il percorso costruito come stringa cresce in modo quadratico.

**Riproduzione:**
```
POST /api/v1/auth/login  Content-Type: application/json  corpo: "["×100000 + "]"×100000
  → 500 {"error":{"code":"INTERNAL_ERROR",…}}; log: «Maximum call stack size exceeded at findControlChars (validation.ts:28)»
```

**Impatto.** Errore non gestito (A10:2025), log rumorosi, piccolo consumo di CPU per richiesta. Nessun dato esposto, server ancora vivo.

**Gravità: Bassa.**

**Correzione.** Scansione iterativa con un limite di profondità (ad esempio 32): oltre il limite → 400 `VALIDATION_ERROR`.

**Dove:** `backend/src/http/validation.ts:28-44`.

**Test:** `v19` «[DIFETTO T-161]».

### T-162 — Eventi di sicurezza senza indirizzo di origine; alcuni rifiuti non registrati (Bassa/Media)

**Che cosa succede.**
- Il serializzatore delle richieste nei log tiene solo `id`, `method` e `url`, e `audit_events` non ha colonne per indirizzo e client. Non esiste quindi nessuna traccia di **da dove** arrivano tentativi, blocchi e accessi.
- Non vengono registrati nel registro:
  - i rifiuti CSRF;
  - i tentativi su e-mail inesistenti (solo una riga `auth.login_failed` nel log, senza e-mail e senza indirizzo);
  - gli accessi negati tra tenant.

**Impatto.** Davanti a un attacco (T-154, T-155) non si può rispondere: non si sa quale indirizzo bloccare, né se due eventi vengono dalla stessa fonte. Per NIS2 o una DPIA è una lacuna di rilevazione.

**Gravità: Bassa/Media.**

**Correzione.**
- Registrare l'indirizzo, preso in modo affidabile dopo la correzione di T-154, e lo user agent negli eventi `auth.*`. Basta aggiungere colonne o metterli in `after`, con una scadenza di conservazione.
- Un evento di sicurezza tenant-agnostico (tabella o log strutturato) per i tentativi su account inesistenti e per i rifiuti CSRF.
- Contatori e allarmi.

**Dove:**
- `backend/src/app.ts:123-131` (serializzatori);
- `backend/src/routes/auth.ts:104`;
- `backend/src/app.ts:241-254`.

**Test:** verifica manuale (lettura del log e del registro dopo le prove).

### T-163 — Igiene dei segreti di sviluppo e del repository (Bassa)

**Che cosa succede.**
1. `backend/.auth-dev-key` (chiave dei segreti TOTP di sviluppo) viene scritto con `mode 0o600`, ma su Windows il permesso è ignorato: il file eredita lettura per `BUILTIN\Users` e modifica per `Authenticated Users`.
2. Alla radice del progetto **non c'è un `.gitignore`**: il progetto non è ancora un repository, ma andrà pubblicato. Le esclusioni stanno solo nei `.gitignore` di `backend/` e `tests/`.
3. Il seed crea credenziali note e un collegamento di reimpostazione fisso (`reimposta-valido`) per l'**amministratore**. Sono dati finti, ma vengono creati in qualunque ambiente diverso da `production` (vedi T-160).

**Impatto.** Sulla macchina di sviluppo un altro utente locale legge la chiave. In caso di pubblicazione distratta rischiano di finire nel repository:
- `.env`;
- `storage/`;
- la chiave;
- `tests/.sec-env/` (log, evidenze).

**Gravità: Bassa.**

**Correzione.**
- `.gitignore` alla radice con `**/.env`, `**/.auth-dev-key`, `**/storage*/`, `tests/.sec-env/` e `*.log`.
- Su Windows, permessi espliciti (`icacls … /inheritance:r /grant:r "%USERNAME%:F"`) oppure chiave in una cartella del profilo utente.
- Prima della pubblicazione, una scansione dei segreti (gitleaks o trufflehog) nel CI.

**Dove:**
- `backend/src/auth/crypto.ts:125-145`;
- radice del progetto;
- `backend/src/seed/auth-demo.ts`.

### T-164 — Intestazioni di sicurezza incomplete e CSP solo nel `<meta>` (Bassa)

**Che cosa succede.**
- Le risposte API non hanno `Content-Security-Policy: default-src 'none'; frame-ancestors 'none'`, `Permissions-Policy` né `Cross-Origin-Opener/Resource-Policy`.
- La CSP del frontend è solo un `<meta>` nel build, quindi:
  - niente `frame-ancestors`;
  - niente segnalazioni;
  - nessuna CSP nel server di sviluppo.
- La CSP ammette `fonts.googleapis.com` e `fonts.gstatic.com`. È anche un tema GDPR: l'indirizzo IP degli utenti va a Google. Conviene ospitare i font in locale.
- HSTS dipende dal proxy, non ancora definito.

**Impatto.** Difesa in profondità più debole contro XSS e clickjacking del frontend, se in futuro comparisse una falla.

**Gravità: Bassa.**

**Correzione.**
- Header HTTP dal server che ospita il frontend: CSP completa con `frame-ancestors 'none'`, HSTS `max-age=63072000; includeSubDomains`, `Referrer-Policy`, `Permissions-Policy: camera=(), microphone=(), geolocation=()`, `Cross-Origin-Opener-Policy: same-origin`.
- Sulle API: `Content-Security-Policy: default-src 'none'; frame-ancestors 'none'`.
- Font in locale.

**Dove:**
- `frontend/vite.config.ts:10-34`;
- `backend/src/app.ts:187-194`.

---

## 6. Che cosa ha retto (in breve)

- Nessuna enumerazione degli utenti, né dalle risposte né dai tempi.
- Nessuna fissazione della sessione e nessun cookie tossing.
- CSRF a prova di token altrui, origini false, `Sec-Fetch-Site`, content-type da form e metodi alternativi.
- Il secondo fattore non si salta e le sfide non si riusano.
- TOTP senza riuso; codici di recupero monouso.
- Modalità demo spenta davvero (`X-Demo-User` → 401 ovunque).
- Avvio rifiutato con le combinazioni pericolose note.
- Tutte le prove BOLA tra organizzazioni, comprese le rotte 0.9.2.
- Collegamenti di invito e reimpostazione robusti.
- Nessun segreto nei log; registro immutabile.
- Dipendenze senza vulnerabilità note.

---

## 7. Test automatici e numeri veri

Istanza dedicata, modello finto, seed azzerato prima di ogni esecuzione.

| Esecuzione | Configurazione | Risultato |
|---|---|---|
| `v19-owasp` da sola | `AUTH_IP_MAX_FAILURES=100000`, demo accesa | **31 test: 21 superati, 8 falliti, 2 saltati.** Gli 8 falliti sono tutti `[DIFETTO]`: T-155 (×2), T-156, T-157, T-158, T-159, T-160 e T-161. Saltati: T-154, facoltativo, e la prova a demo spenta, che richiede l'istanza senza demo |
| `v19` solo T-154 | valori predefiniti, `AGH_V19_IP_LOCKOUT=1` | **1 fallito** (`[DIFETTO T-154]`: la vittima riceve 429) |
| Prova manuale a demo spenta e con scadenze brevi | `AUTH_DEMO_MODE=false`, inattività 60 s, assoluta 120 s | tutti i controlli superati (§4.3, §4.6) |
| Suite completa (`v18` e `v19` comprese) | `AUTH_IP_MAX_FAILURES=100000`, modello finto | vedi sotto |

**Suite completa** (35 file, seed azzerato, modello finto, durata 14 min e 33 s): **518 test, 501 superati, 8 falliti, 9 saltati.**

Gli 8 falliti:
- **7 sono `[DIFETTO]` di `v19`.** In quella esecuzione il test di T-161, che allora usava 5000 livelli, è passato: la soglia di stack overflow cambia con lo stato del processo (5000 livelli → 400 a server «caldo», 20 000 e 100 000 → 500). Il test ora usa 100 000 livelli (200 KB) e fallisce in modo stabile.
- **1 è in `v14-retest-round13`** («più lavori senza domande ripetute»). Il test si aspetta la banca di domande `0.3.3`, mentre il server usa la `0.3.4`. È un'attesa superata del test di un giro precedente, non un difetto di sicurezza. Va aggiornata da chi mantiene quella specifica: le specifiche esistenti non le ho toccate.

Le altre:
- **`v18-auth`: 8 su 8 superati.**
- I 9 saltati richiedono configurazioni speciali:
  - produzione e rate limit in `auth` e `http-hardening`;
  - viaggio nel tempo in `v4`;
  - un caso in `v17`;
  - i 2 di `v19` (T-154 facoltativo, prova a demo spenta).

**Riesecuzione finale di `v19` da sola** dopo il ritocco di T-161: **31 test, 21 superati, 8 falliti (tutti `[DIFETTO]`), 2 saltati.**

Nessuna regressione sulle prove dei giri precedenti.

Come ripetere:
```powershell
# dalla radice; il modello finto deve essere attivo sulla 3199
$env:ANTHROPIC_BASE_URL='http://127.0.0.1:3199'; $env:ANTHROPIC_API_KEY='sk-ant-fake-sec-test'
$env:AUTH_IP_MAX_FAILURES='100000'
powershell -ExecutionPolicy Bypass -File tests/scripts/sec-env.ps1 reset
cd tests; $env:AGH_BASE_URL='http://127.0.0.1:3100/api/v1'; $env:AGH_ALLOW_DESTRUCTIVE='1'; $env:AGH_FAKE_MODEL_URL='http://127.0.0.1:3199'
npx vitest run specs/v19-owasp.test.ts
# T-154 a parte, con l'istanza riavviata SENZA AUTH_IP_MAX_FAILURES:
$env:AGH_V19_IP_LOCKOUT='1'; npx vitest run specs/v19-owasp.test.ts -t "T-154"
```

Alcuni test `[DIFETTO]` (T-155 sul TOTP, T-156, T-157) hanno bisogno di account con i contatori azzerati. Se l'account è già bloccato da un'esecuzione precedente, il test si salta da solo: basta rifare il `reset`.

---

## 8. Che cosa NON ho provato, e perché

| Cosa | Perché |
|---|---|
| Comportamento del **modello vero** (efficacia delle iniezioni nel racconto, fuga delle istruzioni di sistema, rifiuti) e costi reali | Vietato usare il modello e la chiave veri. Ho usato solo il modello finto: le difese lato server sono provate, la risposta del modello no |
| **Prove di carico** (Argon2 come leva di consumo, slowloris, raffiche grandi) | Macchina con meno di 1 GB libero, Docker fragile; prove prolungate vietate |
| **Browser vero**: CSP effettiva, clickjacking, XSS resi, comportamento dei cookie `SameSite` tra siti | Nessun browser avviato. Ho letto il codice del frontend (niente HTML non sanificato) |
| **TLS, HSTS, proxy, cifratura del disco, backup, antivirus sugli allegati** | Infrastruttura non ancora definita |
| **Più copie del server** (contatori e sessioni condivise) | Una sola istanza |
| **Invio delle e-mail** (inviti, reimpostazioni, avvisi) | Non ancora implementato: il collegamento lo genera l'amministratore |
| **Ingegneria sociale**, phishing del secondo fattore (il TOTP non resiste al phishing; WebAuthn sì) | Fuori perimetro |
| Lettura di `backend/.env` | Vietato dalle regole d'ingaggio: non l'ho aperto |

## 9. Raccomandazioni per il test esterno

1. **Perimetro:** la configurazione di produzione vera, cioè proxy con TLS, `NODE_ENV=production`, `AUTH_DEMO_MODE=false`, chiave da un gestore di segreti, almeno due istanze.
2. **Da ripetere per primi:**
   - T-154/T-155 (limiti dietro il proxy, raffiche più grandi);
   - T-157/T-158 (gestione dei fattori);
   - impersonificazione con configurazioni sbagliate (T-160).
3. **Browser:** CSP effettiva, clickjacking, XSS memorizzato nei testi liberi (racconto, segnalazioni, nomi di file) resi dal frontend, flusso dei cookie `__Host-`.
4. **Modello linguistico:** con un modello vero in un tenant di prova, prompt injection indiretta da documenti e racconti, fuga di istruzioni di sistema, rispetto delle quote, revisione di che cosa arriva al fornitore (DPIA).
5. **Resistenza:** prove di carico concordate su `/auth/login` (Argon2), richieste lente e upload grandi, con osservazione della memoria.
6. **Processi:** rotazione della chiave TOTP, revoca di massa delle sessioni, procedura di recupero dell'amministratore, conservazione dei log con gli indirizzi (dopo T-162).
7. Consegnare al tester:
   - questo documento;
   - `01-threat-model.md`;
   - la suite `tests/`, da usare come regressione dopo ogni correzione.
