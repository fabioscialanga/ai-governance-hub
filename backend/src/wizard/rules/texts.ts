/**
 * Testi fissi delle ragioni, dei motivi e delle domande d'esame prodotti dalle regole del Wizard.
 * Le regole restituiscono CHIAVI (`code`) con parametri; il testo in parole semplici sta qui, in un solo posto
 * (doc 08-wizard/08 §3 A0.3: «le stringhe delle ragioni diventano chiavi del vocabolario»).
 * Nessun testo viene dal racconto dell'utente.
 *
 * wizard-rules-0.3.3 (giro 18, voce 15): il testo è in parole semplici e non contiene rimandi di legge; il rimando sta
 * nel campo `reference`. Le domande d'esame (`E.q.*`) portano anche che cosa comporta ogni risposta, il perché e due
 * esempi neutri (uno per il sì, uno per il no: un esempio solo orienterebbe verso quella risposta).
 */
import { art5Letters } from '../facts.js';

export type ExamExamples = { yes: string; no: string };
export type Coded = {
  code: string;
  text: string;
  params?: Record<string, string>;
  /** rimando di legge (solo qui, mai nel testo) */
  reference?: string;
  /** domande d'esame: che cosa comporta ogni risposta, perché conta, due esempi neutri */
  ifYes?: string;
  ifNo?: string;
  why?: string;
  examples?: ExamExamples;
  /** etichette diverse da Sì / No quando la domanda non è un sì/no puro */
  labels?: { yes: string; no: string };
  /** con questa risposta serve una riga in più */
  detailRequiredOn?: 'yes' | 'no';
  detailLabel?: string;
  /** la valutazione si fa con il legale */
  checkWithLawyer?: boolean;
  /** testo da far rivedere a un legale prima del rilascio */
  toReview?: string;
  /** condizioni per esteso (art. 5 b bis / b ter) */
  conditions?: string;
};

type Entry = Omit<Coded, 'code' | 'params'>;

/** Aree sensibili dell'Allegato III in parole (il numero del punto va solo nel `reference`). */
const AREA: Record<string, string> = {
  '1a': 'riconoscimento delle persone a distanza',
  '1b': 'classificazione delle persone dai tratti del corpo',
  '1c': 'riconoscimento delle emozioni',
  '2': 'sicurezza di reti e servizi essenziali',
  '3a': 'istruzione: ammissione e percorso di studio',
  '3b': 'istruzione: valutazione dei risultati',
  '3c': 'istruzione: livello di studio accessibile',
  '3d': 'istruzione: sorveglianza durante esami e prove',
  '4a': 'lavoro: selezione e annunci mirati',
  '4b': 'lavoro: gestione e valutazione delle persone',
  '5a': 'prestazioni e servizi pubblici essenziali',
  '5b': 'affidabilità economica delle persone',
  '5c': 'assicurazioni vita e salute',
  '5d': 'soccorso ed emergenze',
  '8a': 'amministrazione della giustizia',
  '8b': 'elezioni e voto',
};
const areaOf = (p: string) => AREA[p] ?? (p.startsWith('6') ? 'attività di polizia' : p.startsWith('7') ? 'migrazione, asilo e frontiere' : 'area sensibile');
const areas = (points: string) => [...new Set(points.split(/,\s*/).filter(Boolean).map(areaOf))].join('; ');

/** Persone e risultati (chiavi delle schede) in parole, per il cancello delle persone. */
const PEOPLE: Record<string, string> = {
  candidati: 'i candidati',
  dipendenti: 'i dipendenti',
  studenti: 'gli studenti',
  clienti: 'i clienti',
  richiedenti: 'chi chiede una prestazione o un servizio',
  pazienti: 'i pazienti',
  pubblico: 'le persone presenti in un luogo',
  giustizia: 'persone coinvolte in attività di polizia o giustizia',
  altre: 'altre persone',
};
const RESULTS: Record<string, string> = {
  emozioni: 'il riconoscimento delle emozioni',
  attenzione: 'una misura dell’attenzione',
  riconosce: 'il riconoscimento della persona',
  caratteristiche: 'caratteristiche dedotte da volto o voce',
  scelta: 'una scelta tra persone',
  punteggio: 'un punteggio',
  segnalazione: 'una segnalazione',
  proposta: 'un suggerimento su che cosa fare',
  verifica: 'una verifica dell’identità',
  testi: 'testi o risposte',
  aggregato: 'statistiche',
};
const joinWords = (xs: string[]) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} e ${xs.at(-1)}`);
export const peopleText = (keys: string[]) => joinWords(keys.map((k) => PEOPLE[k] ?? k));
export const resultsText = (keys: string[]) => joinWords(keys.map((k) => RESULTS[k] ?? k));

const NOT_CHANGE = 'Questo punto non cambia la proposta: puoi passare alla domanda successiva.';
const SEND_BACK = 'Se la proposta dice altro, non confermare: rimanda all’autore la scheda che non torna.';

const T: Record<string, Entry> = {
  // ragioni dell'inquadramento (R-…)
  'R-ROL.provider': { text: 'chi fornisce il sistema: lo sviluppate voi o lo fate sviluppare per voi', reference: 'AI Act, art. 3, punto 3' },
  'R-ROL.deployer': { text: 'chi usa il sistema: la vostra organizzazione lo usa sotto la propria responsabilità', reference: 'AI Act, art. 3, punto 4' },
  'R-CAT-0.out_of_scope': { text: 'non qualificato come sistema di AI: funziona solo con regole fisse', reference: 'AI Act, art. 3, punto 1' },
  'R-CAT-1.prohibited': { text: 'possibile pratica vietata', reference: 'AI Act, art. 5, paragrafo 1, lettera {letters}' },
  'R-GPAI.provider': { text: 'fornitore di un modello di uso generale', reference: 'AI Act, capo V' },
  'R-CAT-3.exception_not_shown': {
    text: 'non è dimostrato che il sistema si limiti a preparare il lavoro di chi decide: vale l’alto rischio finché Compliance non lo documenta',
    reference: 'AI Act, art. 6, paragrafo 3',
  },
  'R-CAT-3.high_risk_annex_i': { text: 'alto rischio: il sistema fa parte di un prodotto regolato o ne protegge la sicurezza', reference: 'AI Act, art. 6, paragrafo 1, e Allegato I' },
  'R-CAT-3.high_risk_annex_iii': { text: 'alto rischio: area sensibile ({area})', reference: 'AI Act, art. 6, paragrafo 2, e Allegato III, punto {points}' },
  'R-CAT-3.not_high_risk': {
    text: 'area sensibile ({area}), ma il sistema prepara soltanto il lavoro di chi decide: l’eccezione va documentata',
    reference: 'AI Act, Allegato III, punto {points}; art. 6, paragrafo 3',
  },
  'R-CAT-4.transparency': { text: 'solo obblighi di trasparenza: parla con persone o crea contenuti', reference: 'AI Act, art. 50' },
  'R-CAT-4.minimal': { text: 'rischio minimo: nessuna area sensibile e nessun obbligo di trasparenza' },
  'R-CAT-4.minimal_or_transparency': { text: 'rischio minimo o solo trasparenza: un fatto sulla trasparenza non è ancora noto', reference: 'AI Act, art. 50' },
  'R-CAT.undetermined_screening': { text: 'da determinare: la verifica degli usi vietati ha una voce ignota', reference: 'AI Act, art. 5' },
  'R-CAT.undetermined_points': { text: 'da determinare: un’area sensibile resta ignota', reference: 'AI Act, Allegato III' },
  // motivi per cui l'esito è provvisorio
  'P.nature_doubt': { text: 'natura del sistema dubbia: trattato come sistema di AI per prudenza', reference: 'AI Act, art. 3, punto 1' },
  'P.provider_to_confirm': { text: 'ruolo di fornitore da confermare (interpretazione da verificare con un legale): obblighi del fornitore inclusi per prudenza', reference: 'AI Act, art. 3, punto 3' },
  'P.gpai': { text: 'fornitore di modello di uso generale: fuori dal primo rilascio, passa a Compliance', reference: 'AI Act, capo V' },
  'P.annex_i_route': {
    text: 'percorso dei prodotti regolati da chiarire (data 2/8/2028 invece di 2/12/2027): si usa la data più vicina',
    reference: 'AI Act, art. 6, paragrafo 1, e Allegato I',
  },
  'P.art25_to_confirm': {
    text: 'possibile passaggio a fornitore (modifica importante del sistema o sistema messo a vostro nome): da confermare; obblighi del fornitore inclusi per prudenza',
    reference: 'AI Act, art. 25',
  },
  'P.in_use_transitional': {
    text: 'sistema già in uso: il regime transitorio per i sistemi già in uso non è nel catalogo (da verificare con un legale); nessuna esenzione applicata',
    reference: 'AI Act, art. 111',
  },
  'P.annex_i_certification_unknown': { text: 'certificazione di terzi del prodotto da chiarire: trattato come alto rischio (prodotto regolato) per prudenza', reference: 'AI Act, Allegato I' },
  'P.annex_i_role_unknown': { text: 'ruolo nella sicurezza del prodotto da chiarire: trattato come alto rischio (prodotto regolato) per prudenza', reference: 'AI Act, Allegato I' },
  'P.minimal_exam': { text: 'esito minimo provvisorio: {reason}; esame obbligatorio di Compliance prima della conferma' },
  'P.art5f_exception': {
    text: 'emozioni o attenzione di chi lavora, studia o si candida: possibile uso vietato; l’eccezione per motivi medici o di sicurezza la valuta Compliance, non l’utente',
    reference: 'AI Act, art. 5, paragrafo 1, lettera f)',
  },
  'P.guided_mode': { text: 'modalità guidata: nessun esito è definitivo, Compliance legge il racconto prima di confermare' },
  // cancello delle persone (R-PER)
  'G.no_answer': { text: 'manca la risposta su chi riguarda il risultato' },
  'G.unknown_people': { text: 'non è chiaro su chi il sistema produce risultati' },
  'G.varies_by_person': { text: 'il risultato cambia a seconda della persona, ma non è indicata nessuna persona' },
  'G.office_on_people': { text: 'nessuna persona indicata, ma lo usa l’ufficio «{office}»' },
  'G.people': { text: 'il sistema produce {results} su persone identificabili: {people}' },
  // percorso rapido (R-FAST) — esclusioni
  'F.no.category': { text: 'categoria diversa da rischio minimo o solo trasparenza' },
  'F.no.screening': { text: 'la verifica degli usi vietati non è negativa' },
  'F.no.in_use': { text: 'già in uso: il percorso rapido non è una sanatoria' },
  'F.no.external': { text: 'parla con persone esterne: non è un uso interno' },
  'F.no.people': { text: 'produce risultati su persone identificabili' },
  'F.no.fact': { text: '{fact}' },
  // percorso rapido — condizioni da verificare
  'F.maybe.pilot_real_users': { text: 'prova già in corso con persone vere: Compliance verifica che non sia una sanatoria' },
  'F.maybe.stage_unknown': { text: 'fase del progetto non nota' },
  'F.maybe.external_unknown': { text: 'non è chiaro se parla con persone esterne' },
  'F.maybe.fact_unknown': { text: '{fact}: non noto' },
  'F.maybe.legal_basis': { text: 'dati personali: base giuridica già esistente da verificare (Compliance)' },
  'F.maybe.vendor_assessed': { text: 'fornitore già verificato: lo controlla la piattaforma' },
  'F.maybe.vendor_training': { text: 'uso dei dati da parte del fornitore: dalle condizioni contrattuali' },
  'F.maybe.guided': { text: 'modalità guidata: il racconto non è stato letto da un modello, Compliance lo legge prima di concedere il percorso rapido' },
  'F.no.not_ai': { text: 'non è un sistema di intelligenza artificiale: il percorso rapido non serve' },
  // scheda d'esame (R3-06)
  'E.motive.guided': { text: 'modalità senza AI: il racconto non è stato letto da nessuno' },
  'E.motive.prohibited': { text: 'possibile uso vietato: decide Compliance prima di qualunque altro passo', reference: 'AI Act, art. 5, paragrafo 1, lettera {letters}' },
  'G.texts_on_sensitive': { text: 'il sistema scrive o verifica qualcosa su {people}: va controllato che il testo non serva a sceglierli o valutarli' },
  'G.exception_6_3': {
    text: 'area sensibile ({area}) dichiarata non ad alto rischio perché il sistema non decide sulle persone: l’eccezione va verificata e documentata',
    reference: 'AI Act, Allegato III, punto {points}; art. 6, paragrafi 3 e 4',
  },
  // domande d'esame: domanda in parole semplici, che cosa comporta ogni risposta, perché conta, due esempi neutri
  'E.q.creditworthiness': {
    text: 'Il sistema serve a decidere, persona per persona, rate, depositi, cauzioni o limiti di spesa? Cioè a giudicare quanto una persona è affidabile nei pagamenti?',
    ifYes: `Il progetto rientra tra quelli ad alto rischio (valutazione dell’affidabilità economica delle persone) e serviranno più obblighi e controlli. ${SEND_BACK}`,
    ifNo: NOT_CHANGE,
    why: 'Decidere chi ottiene credito o a quali condizioni pesa sull’accesso delle persone a beni e servizi: per questo la legge europea tratta questi sistemi come ad alto rischio.',
    examples: {
      yes: 'un negozio online che decide a quali clienti concedere il pagamento a rate in base al loro profilo',
      no: 'un programma che ricorda ai clienti le rate in scadenza, senza decidere chi può pagare a rate',
    },
    reference: 'AI Act, Allegato III, punto 5, lettera b) — valutazione dell’affidabilità creditizia delle persone fisiche',
  },
  'E.q.manipulation': {
    text: 'Il sistema può approfittare della debolezza di qualcuno (età, difficoltà economiche o altre fragilità) o spingere le persone con tecniche ingannevoli?',
    ifYes: 'È una possibile pratica vietata: il progetto non può partire così. Non confermare: rimanda all’autore spiegando che cosa hai letto, e decidi con chi segue gli usi vietati.',
    ifNo: NOT_CHANGE,
    why: 'In tutta l’Unione europea sono vietati i sistemi che manipolano le persone o sfruttano le loro fragilità per spingerle a scelte che possono danneggiarle.',
    examples: {
      yes: 'offerte più insistenti mostrate proprio ai clienti anziani o in difficoltà con i pagamenti',
      no: 'le stesse offerte mostrate a tutti, con prezzo e condizioni ben visibili',
    },
    reference: 'AI Act, art. 5, paragrafo 1, lettere a) (tecniche manipolative o ingannevoli) e b) (sfruttamento delle vulnerabilità)',
    checkWithLawyer: true,
  },
  'E.q.decides': {
    text: 'Il risultato serve a decidere qualcosa su queste persone? Per esempio assumerle, concedere o revocare qualcosa, ammetterle, o dare a qualcuno la precedenza.',
    ifYes: 'Scrivi quale decisione e, se c’è, in quale area sensibile ricade (lavoro, istruzione, credito, servizi pubblici essenziali, emergenze…): alcune rendono il progetto ad alto rischio. Se nessuna area è pertinente, scrivilo. Se la proposta non ne tiene conto, rimanda all’autore la scheda che non torna.',
    ifNo: NOT_CHANGE,
    detailRequiredOn: 'yes',
    detailLabel: 'Quale decisione? In quale area sensibile ricade (lavoro, credito, servizi pubblici…), oppure «nessuna area sensibile»',
    why: 'Quando un sistema aiuta a decidere sulle persone in certi ambiti la legge chiede più garanzie, anche se alla fine decide una persona.',
    examples: {
      yes: 'un punteggio che stabilisce quali candidati chiamare al colloquio (area: lavoro) o quali richieste servire per prime (area da indicare, oppure «nessuna area sensibile»)',
      no: 'un riassunto che nessuno usa per scegliere chi servire o come trattarlo',
    },
    reference: 'AI Act, art. 6, paragrafo 2, e Allegato III (elenco delle aree ad alto rischio): la risposta indica il punto dell’Allegato III',
  },
  'E.q.no_people': {
    text: 'Dal racconto, il sistema lavora su pratiche, domande, chiamate, ticket o account di qualcuno?',
    ifYes: 'Dietro c’è una persona, anche se l’autore ha risposto il contrario: rimanda all’autore la domanda «chi riguarda il risultato».',
    ifNo: NOT_CHANGE,
    why: 'Una pratica o un ticket appartengono sempre a qualcuno: se il risultato li riguarda, riguarda quella persona, e le verifiche da fare cambiano.',
    examples: { yes: 'un sistema che ordina i ticket dell’assistenza: ogni ticket è di un cliente', no: 'un sistema che ordina i ricambi in magazzino per codice' },
    reference: 'AI Act, art. 6 e Allegato III: le aree ad alto rischio dipendono da chi riguarda il risultato',
  },
  'E.q.other_people': {
    text: 'Le «altre persone» indicate dall’autore sono lavoratori (anche di altre aziende), candidati o persone a cui si mostrano annunci di lavoro, studenti, richiedenti di una prestazione o pazienti?',
    ifYes: 'Rimanda all’autore la domanda «chi riguarda il risultato», perché indichi queste persone: le verifiche da fare cambiano.',
    ifNo: NOT_CHANGE,
    detailRequiredOn: 'yes',
    detailLabel: 'Chi sono, secondo il racconto?',
    why: 'Lavoratori, candidati, studenti, chi chiede una prestazione e i pazienti sono le persone per cui la legge prevede più tutele.',
    examples: {
      yes: 'le «altre persone» sono i rider di un’azienda esterna che consegna per voi: contano come lavoratori',
      no: 'le «altre persone» sono i visitatori del sito che leggono le pagine dei prodotti',
    },
    reference: 'AI Act, Allegato III, punti 3 (istruzione), 4 (lavoro) e 5 (servizi essenziali)',
  },
  'E.q.public_benefit': {
    text: 'Riguarda una prestazione pubblica, o un servizio svolto per conto di un ente pubblico, anche solo per revocarla o farla restituire?',
    ifYes: `Il progetto rientra tra quelli ad alto rischio (prestazioni e servizi pubblici essenziali). ${SEND_BACK}`,
    ifNo: NOT_CHANGE,
    why: 'Da una prestazione pubblica può dipendere la vita quotidiana delle persone: chi la concede, riduce o revoca con un sistema di AI ha più obblighi.',
    examples: {
      yes: 'un sistema che segnala quali beneficiari di un sussidio controllare per chiederne la restituzione',
      no: 'un sistema che risponde alle domande dei clienti su un prodotto commerciale',
    },
    reference: 'AI Act, Allegato III, punto 5, lettera a)',
  },
  'E.q.medical_device': {
    text: 'Il software è un dispositivo medico, o ne fa parte, con marcatura CE di classe IIa o superiore?',
    ifYes: `Il progetto è ad alto rischio come prodotto regolato e segue anche le regole dei dispositivi medici. ${SEND_BACK}`,
    ifNo: NOT_CHANGE,
    why: 'Quando l’AI è parte di un prodotto già controllato per la sicurezza (come i dispositivi medici), la legge la tratta come ad alto rischio.',
    examples: {
      yes: 'un software marcato CE come dispositivo medico che legge le immagini radiologiche e segnala possibili lesioni al medico',
      no: 'un programma che fissa gli appuntamenti dei pazienti',
    },
    reference: 'AI Act, art. 6, paragrafo 1, e Allegato I (prodotti regolati, tra cui i dispositivi medici)',
  },
  'E.q.job_ads': {
    text: 'Si tratta di annunci di lavoro mostrati a persone scelte, cioè mirati?',
    ifYes: `Il progetto rientra tra quelli ad alto rischio (lavoro: annunci mirati). ${SEND_BACK}`,
    ifNo: NOT_CHANGE,
    why: 'Scegliere chi vede un annuncio di lavoro decide chi ha la possibilità di candidarsi.',
    examples: { yes: 'una piattaforma che mostra l’offerta di lavoro solo ai profili che ritiene più adatti', no: 'l’offerta pubblicata sul sito, uguale per chiunque la apra' },
    reference: 'AI Act, Allegato III, punto 4, lettera a)',
  },
  'E.q.emotions': {
    text: 'Il punteggio o la segnalazione nascono dal volto, dalla voce o dal comportamento delle persone, per misurarne l’attenzione o lo stato d’animo?',
    ifYes: 'È una possibile pratica vietata: il progetto non può partire così. Non confermare; un’eventuale eccezione (motivi medici o di sicurezza) la valuta Compliance con il legale.',
    ifNo: NOT_CHANGE,
    why: 'Riconoscere le emozioni di chi lavora o studia è vietato, salvo motivi medici o di sicurezza.',
    examples: {
      yes: 'un sistema che dal tono di voce degli operatori del call center misura quanto sono stressati',
      no: 'un sistema che trascrive le parole della chiamata, senza giudicare lo stato d’animo',
    },
    reference: 'AI Act, art. 5, paragrafo 1, lettera f)',
    checkWithLawyer: true,
  },
  'E.q.exception_6_3': {
    text: 'Il sistema decide o valuta le persone, o prepara soltanto il lavoro di chi decide? E l’eccezione è messa per iscritto (dal fornitore o da voi)?',
    labels: { yes: 'Decide o valuta le persone', no: 'Prepara soltanto il lavoro' },
    ifYes: `L’eccezione non vale: il progetto è ad alto rischio. ${SEND_BACK}`,
    ifNo: 'L’eccezione può valere, se è messa per iscritto: scrivi da chi e dove.',
    detailRequiredOn: 'no',
    detailLabel: 'L’eccezione è messa per iscritto? Da chi (fornitore o voi)?',
    why: 'Un sistema che lavora in un’area sensibile può non essere ad alto rischio solo se non decide né valuta le persone, e chi lo sostiene lo deve documentare.',
    examples: { yes: 'un programma che dà un voto ai candidati', no: 'un programma che riordina i documenti di una pratica senza esprimere giudizi sulla persona' },
    reference: 'AI Act, art. 6, paragrafi 3 e 4',
    checkWithLawyer: true,
  },
  'E.q.texts_on_sensitive': {
    text: 'Il testo prodotto (per esempio il riassunto di un CV o di una pratica) serve a scegliere, valutare o dare la precedenza a queste persone?',
    ifYes: 'Rimanda all’autore la scheda «a che cosa serve il risultato»: un testo che serve a scegliere o valutare persone cambia l’inquadramento.',
    ifNo: NOT_CHANGE,
    why: 'Anche un semplice riassunto, se serve a scegliere tra persone, pesa sulla decisione.',
    examples: { yes: 'il riassunto dei CV che la selezionatrice usa per decidere chi chiamare', no: 'il riassunto dei CV che serve solo ad archiviarli' },
    reference: 'AI Act, art. 6 e Allegato III (ad esempio il punto 4 per il lavoro)',
  },
  'E.q.art5_check': {
    text: 'Il racconto conferma che il sistema fa davvero l’uso vietato indicato tra i motivi dell’esame?',
    ifYes: 'Il possibile uso vietato è confermato: il progetto non può partire così. Decidi se l’uso non si avvia o va sospeso.',
    ifNo: 'Il racconto dice altro: rimanda all’autore la scheda che non torna, con la frase del racconto.',
    why: 'Il Wizard si ferma su un sospetto calcolato dalle risposte: è una persona che legge il racconto a dire se il sospetto è fondato.',
    examples: {
      yes: 'le risposte parlano di «capire le emozioni» e il racconto dice che il sistema misura l’umore dei dipendenti dalle telecamere',
      no: 'le risposte parlano di «capire le emozioni», ma il racconto descrive solo un riassunto delle chiamate',
    },
    reference: 'AI Act, art. 5 (pratiche vietate)',
    checkWithLawyer: true,
  },
  'E.q.art5_exception': {
    text: 'Vale un’eccezione prevista dalla legge (per esempio motivi medici o di sicurezza, nel caso delle emozioni)?',
    ifYes: 'Scrivi quale eccezione e perché: la valuti con il legale prima di decidere.',
    ifNo: 'Nessuna eccezione: resta il possibile uso vietato.',
    detailRequiredOn: 'yes',
    detailLabel: 'Quale eccezione, e da che cosa risulta?',
    why: 'Alcuni divieti hanno eccezioni strette: non le decide chi compila, le valuta Compliance con il legale.',
    examples: { yes: 'un sistema che rileva la sonnolenza dei conducenti per la loro sicurezza', no: 'un sistema che misura l’umore dei venditori per decidere i premi' },
    reference: 'AI Act, art. 5 (eccezioni previste nelle singole lettere)',
    checkWithLawyer: true,
  },
  'E.q.art5_bis_conditions': {
    text: 'Per i contenuti intimi o sessuali generati o modificati dal sistema: valgono davvero le condizioni del divieto (riportate per intero nelle condizioni della domanda)?',
    ifYes: 'Il divieto si applica: il progetto non può partire così.',
    ifNo: 'Il divieto non si applica per queste condizioni: scrivi perché, la valutazione resta da fare con il legale.',
    detailRequiredOn: 'no',
    detailLabel: 'Perché le condizioni non valgono?',
    why: 'Il divieto vale solo a certe condizioni (scopo previsto, risultato prevedibile senza misure di sicurezza adeguate): vanno verificate una per una.',
    examples: {
      yes: 'un generatore di immagini senza filtri che produce facilmente immagini intime di persone reali',
      no: 'un generatore di immagini con filtri che bloccano i contenuti intimi e le immagini di persone reali',
    },
    conditions:
      'Mettere il sistema sul mercato o in servizio è vietato solo se generare o modificare quel materiale è lo scopo previsto, oppure se è un risultato ragionevolmente prevedibile e ripetibile senza modifiche tecniche importanti e mancano misure di sicurezza ragionevoli e adeguate. Usarlo è vietato solo se chi lo usa lo fa per generare o modificare quel materiale. Non è manipolazione un intervento che non mostra di più le parti intime e non cambia la natura degli atti ritratti. Questi elementi li valuta Compliance, con il legale.',
    reference: 'AI Act, art. 5, paragrafo 1, lettere b bis) e b ter), e paragrafi 1 bis e 1 ter (testo consolidato verificato il 4/12/2026)',
    checkWithLawyer: true,
    toReview: 'da rivedere con un legale',
  },
  'E.q.merged_lines': {
    text: 'Le risposte valgono per tutte le righe che l’autore ha unito come passaggi dello stesso lavoro ({lines})?',
    labels: { yes: 'Sì, valgono per tutte', no: 'No, una riga va trattata a parte' },
    ifYes: 'Le righe si possono tenere insieme: questo punto non cambia la proposta.',
    ifNo: 'Rimanda all’autore la scheda «Sono passaggi dello stesso lavoro o lavori diversi?»: una riga va trattata a parte.',
    why: 'Se una delle righe riguarda persone, decisioni su persone o un’area sensibile, unirla alle altre può nascondere un obbligo.',
    examples: {
      yes: 'trascrivere le chiamate e poi riassumerle per l’archivio: sono passaggi dello stesso lavoro',
      no: 'trascrivere le chiamate e poi dare un voto agli operatori: sono lavori diversi',
    },
    reference: 'AI Act, art. 6 e Allegato III (ogni uso si classifica per sé)',
  },
  'E.return_rule': {
    text: 'Se il racconto contraddice una risposta di fatto, rimanda all’utente la scheda con la frase del racconto: Compliance non corregge le risposte, le fa rivedere. Se le risposte reggono, conferma con la riga «racconto letto, persone e finalità verificate».',
  },
};

const split = (v: string | undefined) => (v ?? '').split(/,\s*/).filter(Boolean);

function fill(tpl: string, params: Record<string, string>): string {
  // le lettere dell'art. 5 restano chiavi nei parametri (`ba`, `bb`) e si mostrano «b bis)», «b ter)»
  return tpl.replace(/\{(\w+)\}/g, (_m, k: string) =>
    k === 'letters' && params[k]
      ? art5Letters(params[k].split(/,\s*/))
      : k === 'area'
        ? areas(params.points ?? '')
        : k === 'people'
          ? peopleText(split(params.people))
          : k === 'results'
            ? resultsText(split(params.results)) || 'un risultato'
            : params[k] ?? '',
  );
}

export function text(code: string, params: Record<string, string> = {}): string {
  const e = T[code];
  if (!e) throw new Error(`testo mancante per ${code}`);
  return fill(e.text, params);
}

export function coded(code: string, params?: Record<string, string>): Coded {
  const e = T[code];
  if (!e) throw new Error(`testo mancante per ${code}`);
  const p = params ?? {};
  const out: Coded = { code, text: fill(e.text, p) };
  if (params) out.params = params;
  for (const [k, v] of Object.entries(e)) {
    if (k === 'text' || v === undefined) continue;
    (out as Record<string, unknown>)[k] = typeof v === 'string' ? fill(v, p) : v;
  }
  return out;
}

export const ALL_TEXT_CODES = Object.keys(T);
