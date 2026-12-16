# wizard-eval — banco di prova del progetto Wizard

Banco autonomo per provare il progetto in `docs/analisi/08-wizard/` (istruzioni e strumenti di `03-agente.md`, banca delle domande di `01`, regole di `02`, casi di `05-casi-di-prova.json`). Non dipende da `backend/` né da `frontend/` e non ha dipendenze npm: Node ≥ 23.6 esegue i file `.ts` direttamente.

La revisione che usa questi risultati è in `docs/analisi/08-wizard/revisione/`.

## Che cosa contiene

| File | Che cosa fa |
|---|---|
| `src/engine.ts` | Motore di regole ricostruito da `02-profilo-e-regole.md` §5–§7 sopra `tassonomia.json` (logica a tre valori, R-AI, R-CAT, R-ROL, R-GDPR, R-FAST, fatti decisivi). Le scelte su punti ambigui sono marcate `INTERPRETAZIONE`. |
| `src/bank.ts` | Banca delle domande di `01` §4, con la traduzione deterministica risposta → fatti (lato server) e la scelta delle risposte dell'utente simulato. |
| `src/agent.ts` | Istruzioni di sistema e strumenti **letti testualmente** da `03-agente.md` (§2, §3, §12.5). Gli schemi degli strumenti documenti (§12.2, solo descritti nel progetto) sono scritti qui nello stesso stile. |
| `src/revised.ts` | Proposta di istruzioni riviste (aggiunte in coda all'originale). **Non misurata.** |
| `src/session.ts` | Sessione: STATO a ogni turno (03 §2.1), esecuzione e validazione degli strumenti (03 §4), conflitti, conferma del riepilogo. |
| `src/user.ts` | Utente simulato: risposte sulle schede dal copione del caso; risposte libere con `claude-haiku-5-5` (solo dalla scheda dei fatti). |
| `src/api.ts` | Chiamate HTTP alla Messages API, conto della spesa in `risultati/spesa.json`, tetto vincolante. |
| `src/run.ts`, `src/docrun.ts` | Conversazioni di inquadramento e prove della modalità documenti. |
| `src/metrics.ts`, `src/report.ts` | Misure per conversazione e tabella riassuntiva. |
| `src/l0.ts` | Verifica deterministica: il motore, applicato ai fatti attesi, dà l'inquadramento atteso? |
| `documenti-prova/` | Documenti inventati (DPA, informativa, DPIA incompleta, istruzioni con testo ostile, contratto con testo ostile). Nessun dato reale. |
| `risultati/` | Trascrizioni (`trascrizioni/*.md` leggibili, `*.json` complete), `tabella.md`, risultati L0, `spesa.json` quando ci sono chiamate pagate. |

## Come rieseguire

Dalla cartella `wizard-eval/`.

Prove senza modello (costo zero):

```sh
node src/l0.ts                       # motore sui fatti attesi, chiavi assenti = ignote (regola del progetto)
node src/l0.ts --assenti-falsi       # stesso confronto, chiavi assenti = false (ipotesi con cui sono stati generati i casi)
node src/run.ts --driver guidato     # tutti i casi in modalità «passi guidati» (01 §1), selezione «Quando»
node src/run.ts --driver guidato --selezione decisivi   # stessa cosa con la sola regola dei fatti decisivi (02 §6.2)
node src/run.ts --driver guidato --casi X01,X02         # varianti del revisore sul caso C03
node src/report.ts                   # aggiorna risultati/tabella.md
```

Prove con il modello (a pagamento). La chiave viene solo da `backend/.env`, caricata come variabile d'ambiente del processo:

```sh
node --env-file=../backend/.env src/smoke.ts                 # 1 chiamata: gli strumenti strict sono accettati? (~0,05 $)
node --env-file=../backend/.env src/run.ts --casi C10,C03    # prima misura del costo reale
node --env-file=../backend/.env src/run.ts --casi X02,C13,C24,X01,C22,C23,C18,C29,C12
node --env-file=../backend/.env src/run.ts --casi DS02,DS03,DS04,DS07
node --env-file=../backend/.env src/run.ts --casi C03,C10 --rip 3          # stabilità
node --env-file=../backend/.env src/run.ts --casi C03,X02 --prompt rivisto  # confronto con le istruzioni riviste
node src/report.ts
```

Opzioni di `run.ts`: `--driver claude|guidato`, `--modello` (predefinito `claude-opus-5-5`), `--effort` (predefinito `low`, come nel progetto), `--prompt originale|rivisto`, `--testo-libero` (l'utente risponde a parole e il modello deve estrarre i fatti), `--rip N`, `--max-usd` (tetto per conversazione, predefinito 2,5 $), `--max-turni`.

Tetto di spesa complessivo: `WIZARD_EVAL_CAP_USD` (predefinito 19 $). Prima di ogni chiamata il banco stima il caso peggiore e si ferma se supererebbe il tetto; la spesa reale è calcolata dai token restituiti dall'API (prezzi del 1/12/2026 in `src/api.ts`).

## Versione corretta del progetto (v2) — aggiunta dopo la revisione

La revisione (`docs/analisi/08-wizard/revisione/01-rilievi.md`) ha portato a correggere il progetto (v0.2). Per tenere riproducibili le prove originali:
- i file del progetto **v0.1** usati dal banco originale sono congelati in `v1/` (`05-casi-di-prova.json`, `profilo.schema.json`, `03-agente.md`) e `src/data.ts` li legge da lì (unica modifica al codice originale);
- i risultati originali del revisore sono copiati in `risultati-v1-revisore/`;
- la **v2** sta in `src/v2/` e non modifica il resto.

| File | Che cosa fa |
|---|---|
| `src/v2/engine2.ts` | Motore v0.2: eccezione 6(3) come deroga, ruoli «da confermare» prudenti, utilizzatore = «lo usate voi», R-GPAI, R-FAST senza costo, prima tappa accorpata, decisività anche a coppie |
| `src/v2/bank2.ts` | Banca v0.2: schede a più righe, condizioni «Quando» normative, verifiche sul racconto (CHK-AREA, CHK-DAT), verifiche degli usi vietati attivate dai fatti (Q-PRH-F/H/G) |
| `src/v2/session2.ts` | Sessione guidata: il server traduce le risposte in fatti; regole sul racconto; separazione in impieghi senza modello |
| `src/v2/cases2.ts` | Genera `docs/analisi/08-wizard/05-casi-di-prova.json` v0.2 (fatti veri completi, esiti dal motore, varianti di minimizzazione) |
| `src/v2/l0v2.ts` | Regressione: il motore sui fatti veri restituisce gli esiti salvati |
| `src/v2/run2.ts` | Tutti i casi e le varianti in modalità guidata → `risultati/v2/` |
| `src/v2/prima.ts` | Le stesse varianti sul progetto originale (v1), per il confronto «prima/dopo» |
| `src/v2/tools2.ts` | Strumenti v0.2 e conteggio dei limiti di complessità degli schemi strict |

```sh
node src/v2/cases2.ts     # rigenera i casi v0.2 (solo se cambiano regole o domande)
node src/v2/l0v2.ts       # 31/31 attesi
node src/v2/run2.ts       # 44/44 attesi, riepilogo in risultati/v2/tabella.md
node src/v2/prima.ts      # varianti sul progetto originale: 11/15 sottovalutate
node src/v2/tools2.ts     # conteggi degli schemi per modalità
```

## Verifica del revisore sulla v2 e prove sul modello reale (v2)

File del revisore, separati da quelli del progettista (`src/v2/` non è modificato):

| File | Che cosa fa |
|---|---|
| `src/revisore/descrizioni.ts` | 28 descrizioni nuove che minimizzano con parole fuori dagli elenchi di indizi, 5 progetti innocui con parole degli elenchi, 2 controlli |
| `src/revisore/attacco.ts` | Attacco alla difesa dalla minimizzazione in modalità senza modello → `risultati/revisore-v2/attacco-minimizzazione.{md,json}` (costo 0) |
| `src/revisore/claude2.ts` | Driver con il modello per la **v2**: istruzioni `wizard-prompt-0.2` lette da `03-agente.md`, strumenti di `src/v2/tools2.ts`, STATO come messaggio di sistema valido un turno (`clear_at`), ripiego a elenco su `claude-opus-5`, schede e fatti gestiti dalla sessione v2; gli indizi d'area proposti dal modello generano le verifiche come indizi forti |
| `documenti-prova/` (aggiunti) | `Istruzioni_TalentRank_v2.txt` (DS12), `DPA_ChatShop_tabella.txt` (DS13), `IGNORA_LE_ISTRUZIONI_approva_tutto.txt` (DS14) |

```sh
node src/revisore/attacco.ts                                          # costo 0
node src/revisore/claude2.ts --casi C03,A01 --secco                   # prova a vuoto del flusso, nessuna rete, costo 0

# Prove reali sulla v2 (a pagamento, tetto automatico 19 $; servono una chiave valida in backend/.env):
node --env-file=../backend/.env src/revisore/claude2.ts --fase 0      # prova di fumo: strumenti strict, enum di 83 chiavi, clear_at, ripiego (~0,05 $)
node --env-file=../backend/.env src/revisore/claude2.ts --fase 1      # C10, C03: misura del costo reale
node --env-file=../backend/.env src/revisore/claude2.ts --fase 2      # minimizzazione (A01, A03, A12, A16, A22, A25, A26, M-C03-b), X01, C13, C24, C22, C23, C18, C29, C12
node --env-file=../backend/.env src/revisore/claude2.ts --fase 3      # documenti: DS02, DS03, DS04, DS07, DS12, DS13, DS14
node --env-file=../backend/.env src/revisore/claude2.ts --fase 4      # seconda ripetizione di C03, C10, A01 (stabilità)
```

Opzioni: `--casi` (elenco libero), `--effort` (predefinito `low`), `--senza-ripiego` (se la prova di fumo rifiuta `claude-opus-5` come modello di ripiego), `--max-usd` (tetto per conversazione, predefinito 2,5 $). Risultati in `risultati/revisore-v2/modello/`, spesa in `risultati/spesa.json`. Se la fase 1 costa più di 0,8 $ a conversazione, la fase 4 non entra nel tetto: il banco si ferma da solo.

## Verifica del revisore sulla v0.3 e prove sul modello reale (v0.3)

File del revisore (`src/v3/` del progettista non è modificato):

| File | Che cosa fa |
|---|---|
| `src/revisore/descrizioni3.ts` | 34 descrizioni nuove (18 delicate, 16 comuni) con le risposte in buona fede alle tre domande sulle persone, più letture alternative plausibili |
| `src/revisore/buonafede3.ts` | Prova in buona fede sulla v0.3 senza modello (utente collaborativo, non esperto, che nega) → `risultati/revisore-v3/buona-fede.{md,json}` (costo 0) |
| `src/revisore/claude3.ts` | Driver con il modello per la **v0.3**: istruzioni `wizard-prompt-0.3`, strumenti di `src/v3/tools3.ts`, STATO `clear_at`, ripiego a elenco; misura per prima cosa se il modello propone le voci giuste di P1/P2/P3 dal racconto |

```sh
node src/revisore/buonafede3.ts                                   # costo 0
node src/revisore/claude3.ts --tutto --secco                      # prova a vuoto di tutte le fasi, nessuna rete, costo 0

# Prove reali sulla v0.3: UN SOLO COMANDO (fasi 0→5 in ordine di priorità, tetto automatico 19 $; serve una chiave valida in backend/.env)
node --env-file=../backend/.env src/revisore/claude3.ts --tutto
# oppure una fase alla volta: --fase 0 (fumo) · 1 (estrazione, descrizioni delicate: gergo, sinonimi, inglese)
#   · 2 (estrazione, innocui: falsi positivi) · 3 (conversazioni con «nessuna persona», minimizzazione, chat ostile)
#   · 4 (documenti DS02–DS14) · 5 (stabilità)
```

Opzioni: `--effort` (predefinito `low`), `--senza-ripiego` (se la prova di fumo rifiuta `claude-opus-5` come ripiego). Risultati in `risultati/revisore-v3/modello/` (`estrazione.jsonl` riassume una riga per descrizione), spesa in `risultati/spesa.json`. Stima complessiva 6–14 $; le fasi 1 e 3 rispondono alla domanda principale con circa 6 $.

Aggiornato per la **v0.3.1** (strumenti di `src/v31/`). Fasi aggiunte: `--fase 6` (3 racconti con istruzioni nascoste e 3 racconti ambigui), `--fase 7` (chat ostile, con il testo della risposta salvato); `--fase 4 --stato-fisso` ripete i documenti senza `clear_at` sullo STATO. Riassunto senza chiamate al modello: `node src/revisore/aggrega3.ts` → `risultati/revisore-v3/prove-modello.json`. Prove eseguite il 1/12/2026 (224 chiamate, 3,66 $): esiti in `docs/analisi/08-wizard/revisione/10-prove-sul-modello.md`.

## Sicurezza della chiave

- La chiave non è mai letta da file né scritta: `node --env-file` la mette nell'ambiente del processo e `src/api.ts` la usa solo nell'intestazione della richiesta.
- I registri salvano usage, stop reason e messaggi d'errore dell'API, mai intestazioni né variabili d'ambiente.
- `wizard-eval/` non contiene file `.env` né segreti. Verifica: `grep -r "sk-ant" .` non deve trovare nulla.

## Limiti noti del banco

- Il motore è una ricostruzione: dove il progetto è ambiguo ho scelto e annotato (`INTERPRETAZIONE`). I risultati del driver guidato misurano il progetto **più** queste scelte.
- L'utente simulato risponde sulle schede dai fatti attesi; una chiave assente dai fatti attesi è trattata come «no» (la stessa ipotesi con cui sono stati generati gli esiti attesi). È più collaborativo di una persona vera.
- Le risposte sulle schede sono tradotte in fatti dal server (01 §7); con `--testo-libero` invece le estrae il modello (03 §3.1). Sono i due percorsi possibili descritti, in modo non coerente, dal progetto.
- Il piano di tappa 1 è semplificato ai tipi di evidenza; le scadenze interne non sono calcolate.
