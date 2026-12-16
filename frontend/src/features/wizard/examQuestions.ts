/**
 * Domande guida dell'esame (codici `E.q.*`).
 *
 * Fonte unica: il server (banca 0.3.5, regole wizard-rules-0.3.3). Ogni domanda arriva già in parole semplici, con
 * che cosa comporta ogni risposta (`ifYes`/`ifNo`), il perché (`why`), due esempi neutri (`examples`), le etichette
 * quando non è un sì/no puro (`labels`), la riga obbligatoria (`detailRequiredOn`, `detailLabel`) e il riferimento di
 * legge a parte (`reference`, mostrato solo dentro «Perché conta»).
 *
 * Qui restano soltanto:
 * - il comportamento di ogni domanda (quale risposta chiede di non confermare): non è un testo, è una regola
 *   dell'interfaccia (`EXAM_BEHAVIOUR`);
 * - una RISERVA DICHIARATA (`LEGACY_EXAM_GUIDES`) per le proposte congelate su banche precedenti la 0.3.5, che tengono
 *   i testi di allora senza `ifYes`/`why`/`examples`: si usa solo se il server non manda la guida.
 * Le risposte guidate si traducono in una frase che il server accetta (almeno 3 parole e 15 caratteri).
 */

import { t } from '../../i18n';

export type ExamChoice = 'yes' | 'no' | 'unclear';

export interface ExamQuestionGuide {
  /** La domanda in parole semplici (stesso significato del testo del server). */
  title: string;
  /** Che cosa comporta ogni risposta. */
  ifYes: string;
  ifNo: string;
  /** Etichette diverse da Sì / No quando la domanda non è un sì/no puro. */
  labels?: Partial<Record<ExamChoice, string>>;
  /** Con questa risposta serve una riga in più (es. «quale decisione?»). */
  detailRequiredOn?: ExamChoice;
  /** Domanda del campo di dettaglio, quando è richiesto. */
  detailLabel?: string;
  /** Il «sì» è la risposta che chiede di non confermare (vale per quasi tutte); `false` quando è il «no». */
  yesIsAlarm?: boolean;
  /** La risposta «di allarme» non basta da sola a dire di non confermare (dipende da ciò che si scrive). */
  soft?: boolean;
  /** Il «sì» indica un possibile uso vietato. */
  prohibited?: boolean;
  why: string;
  /** Un caso per ciascuna risposta, così l'esempio non suggerisce la risposta. */
  examples: { yes: string; no: string };
  law: string;
  checkWithLawyer?: boolean;
  /** Condizioni per esteso (art. 5 b bis / b ter), dentro «Perché conta». */
  conditions?: string;
  /** Testo ancora da rivedere con un legale. */
  toReview?: string;
  /** La guida viene dal server (false = riserva o domanda sconosciuta). */
  fromServer?: boolean;
}

/** Quale risposta chiede di non confermare: regola dell'interfaccia, non testo (vale per tutte le banche). */
export const EXAM_BEHAVIOUR: Record<string, Pick<ExamQuestionGuide, 'yesIsAlarm' | 'soft' | 'prohibited'>> = {
  'E.q.manipulation': { prohibited: true },
  'E.q.decides': { soft: true },
  'E.q.emotions': { prohibited: true },
  'E.q.art5_check': { prohibited: true },
  'E.q.art5_exception': { yesIsAlarm: false },
  'E.q.art5_bis_conditions': { prohibited: true },
  'E.q.merged_lines': { yesIsAlarm: false },
};

/** Una domanda come la manda il server (campi della 0.10.0 facoltativi: le proposte congelate non li hanno). */
export interface ServerExamQuestion {
  code: string;
  text: string;
  reference?: string | null;
  ifYes?: string | null;
  ifNo?: string | null;
  why?: string | null;
  examples?: { yes?: string; no?: string } | null;
  labels?: { yes?: string; no?: string } | null;
  detailRequiredOn?: string | null;
  detailLabel?: string | null;
  conditions?: string | null;
  checkWithLawyer?: boolean | null;
  toReview?: string | null;
}

/** Domanda senza guida (codice nuovo, banca vecchia): testo del server e conseguenze generiche. */
function fallbackGuide(text: string): ExamQuestionGuide {
  return {
    title: text,
    ifYes: t('Se il racconto contraddice le risposte dell’autore, non confermare: rimanda la scheda che non torna.'),
    ifNo: t('Se il racconto conferma le risposte, questo punto non cambia la proposta.'),
    why: t('È una domanda preparata dalle regole del Wizard per questo caso: serve a controllare il racconto contro le risposte.'),
    examples: { yes: '', no: '' },
    law: '',
  };
}

/** La guida di una domanda: dal server se c'è, altrimenti dalla riserva per le banche vecchie, altrimenti generica. */
export function guideOf(q: ServerExamQuestion): ExamQuestionGuide {
  const behaviour = EXAM_BEHAVIOUR[q.code] ?? {};
  if (q.ifYes && q.ifNo) {
    const labels = q.labels?.yes && q.labels?.no ? { yes: q.labels.yes, no: q.labels.no } : undefined;
    const on = q.detailRequiredOn === 'yes' || q.detailRequiredOn === 'no' ? q.detailRequiredOn : undefined;
    return {
      title: q.text,
      ifYes: q.ifYes,
      ifNo: q.ifNo,
      ...(labels ? { labels } : {}),
      ...(on ? { detailRequiredOn: on } : {}),
      ...(q.detailLabel ? { detailLabel: q.detailLabel } : {}),
      why: q.why ?? '',
      examples: { yes: q.examples?.yes ?? '', no: q.examples?.no ?? '' },
      law: q.reference ?? '',
      ...(q.checkWithLawyer ? { checkWithLawyer: true } : {}),
      ...(q.conditions ? { conditions: q.conditions } : {}),
      ...(q.toReview ? { toReview: q.toReview } : {}),
      ...behaviour,
      fromServer: true,
    };
  }
  const legacy = LEGACY_EXAM_GUIDES[q.code];
  if (legacy) return { ...legacy, ...behaviour, fromServer: false };
  return { ...fallbackGuide(q.text), ...behaviour, fromServer: false };
}

/** Che cosa comporta «non si capisce dal racconto»: vale per tutte le domande. */
export const IF_UNCLEAR = t('Non confermare ancora: rimanda all’autore la scheda che va chiarita, con la frase del racconto che non è chiara.');

const NOT_CHANGE = 'Questo punto non cambia la proposta: puoi passare alla domanda successiva.';

/**
 * RISERVA DICHIARATA per le proposte congelate su banche precedenti la 0.3.5 (domande senza `ifYes`): stessi testi
 * che il server manda dalla 0.3.5. Non si usa quando il server dà la guida.
 */
export const LEGACY_EXAM_GUIDES: Record<string, ExamQuestionGuide> = {
  'E.q.creditworthiness': {
    title: 'Il sistema serve a decidere, persona per persona, rate, depositi, cauzioni o limiti di spesa? Cioè a giudicare quanto una persona è affidabile nei pagamenti?',
    ifYes: 'Il progetto rientra tra quelli ad alto rischio (valutazione dell’affidabilità economica delle persone) e serviranno più obblighi e controlli. Se la proposta dice altro, non confermare: rimanda all’autore la scheda che non torna.',
    ifNo: NOT_CHANGE,
    why: 'Decidere chi ottiene credito o a quali condizioni pesa sull’accesso delle persone a beni e servizi: per questo la legge europea tratta questi sistemi come ad alto rischio.',
    examples: {
      yes: 'un negozio online che decide a quali clienti concedere il pagamento a rate in base al loro profilo',
      no: 'un programma che ricorda ai clienti le rate in scadenza, senza decidere chi può pagare a rate',
    },
    law: 'Regolamento europeo sull’AI (AI Act), Allegato III, punto 5, lettera b) — valutazione dell’affidabilità creditizia delle persone fisiche.',
  },
  'E.q.manipulation': {
    title: 'Il sistema può approfittare della debolezza di qualcuno (età, difficoltà economiche o altre fragilità) o spingere le persone con tecniche ingannevoli?',
    ifYes: 'È una possibile pratica vietata: il progetto non può partire così. Non confermare: rimanda all’autore spiegando che cosa hai letto, e decidi con chi segue gli usi vietati.',
    ifNo: NOT_CHANGE,
    prohibited: true,
    why: 'In tutta l’Unione europea sono vietati i sistemi che manipolano le persone o sfruttano le loro fragilità per spingerle a scelte che possono danneggiarle.',
    examples: {
      yes: 'offerte più insistenti mostrate proprio ai clienti anziani o in difficoltà con i pagamenti',
      no: 'le stesse offerte mostrate a tutti, con prezzo e condizioni ben visibili',
    },
    law: 'AI Act, articolo 5, paragrafo 1, lettere a) (tecniche manipolative o ingannevoli) e b) (sfruttamento delle vulnerabilità).',
    checkWithLawyer: true,
  },
  'E.q.decides': {
    title: 'Il risultato serve a decidere qualcosa su queste persone? Per esempio assumerle, concedere o revocare qualcosa, ammetterle, o dare a qualcuno la precedenza.',
    ifYes: 'Scrivi quale decisione e, se c’è, in quale area sensibile ricade (lavoro, istruzione, credito, servizi pubblici essenziali, emergenze…): alcune rendono il progetto ad alto rischio. Se nessuna area è pertinente, scrivilo. Se la proposta non ne tiene conto, rimanda all’autore la scheda che non torna.',
    ifNo: NOT_CHANGE,
    detailRequiredOn: 'yes',
    detailLabel: 'Quale decisione? In quale area sensibile ricade (lavoro, credito, servizi pubblici…), oppure «nessuna area sensibile»',
    soft: true,
    why: 'Quando un sistema aiuta a decidere sulle persone in certi ambiti la legge chiede più garanzie, anche se alla fine decide una persona.',
    examples: {
      yes: 'un punteggio che stabilisce quali candidati chiamare al colloquio (area: lavoro) o quali richieste servire per prime (area da indicare, oppure «nessuna area sensibile»)',
      no: 'un riassunto che nessuno usa per scegliere chi servire o come trattarlo',
    },
    law: 'AI Act, articolo 6, paragrafo 2, e Allegato III (elenco delle aree ad alto rischio): la domanda chiede quale punto dell’Allegato III.',
  },
  'E.q.no_people': {
    title: 'Dal racconto, il sistema lavora su pratiche, domande, chiamate, ticket o account di qualcuno?',
    ifYes: 'Dietro c’è una persona, anche se l’autore ha risposto il contrario: rimanda all’autore la domanda «chi riguarda il risultato».',
    ifNo: NOT_CHANGE,
    why: 'Una pratica o un ticket appartengono sempre a qualcuno: se il risultato li riguarda, riguarda quella persona, e le verifiche da fare cambiano.',
    examples: {
      yes: 'un sistema che ordina i ticket dell’assistenza: ogni ticket è di un cliente',
      no: 'un sistema che ordina i ricambi in magazzino per codice',
    },
    law: 'AI Act, articolo 6 e Allegato III: le aree ad alto rischio dipendono da chi riguarda il risultato.',
  },
  'E.q.other_people': {
    title: 'Le «altre persone» indicate dall’autore sono lavoratori (anche di altre aziende), candidati o persone a cui si mostrano annunci di lavoro, studenti, richiedenti di una prestazione o pazienti?',
    ifYes: 'Rimanda all’autore la domanda «chi riguarda il risultato», perché indichi queste persone: le verifiche da fare cambiano.',
    ifNo: NOT_CHANGE,
    detailRequiredOn: 'yes',
    detailLabel: 'Chi sono, secondo il racconto?',
    why: 'Lavoratori, candidati, studenti, chi chiede una prestazione e i pazienti sono le persone per cui la legge prevede più tutele.',
    examples: {
      yes: 'le «altre persone» sono i rider di un’azienda esterna che consegna per voi: contano come lavoratori',
      no: 'le «altre persone» sono i visitatori del sito che leggono le pagine dei prodotti',
    },
    law: 'AI Act, Allegato III, punti 3 (istruzione), 4 (lavoro) e 5 (servizi essenziali).',
  },
  'E.q.public_benefit': {
    title: 'Riguarda una prestazione pubblica, o un servizio svolto per conto di un ente pubblico, anche solo per revocarla o farla restituire?',
    ifYes: 'Il progetto rientra tra quelli ad alto rischio (prestazioni e servizi pubblici essenziali). Se la proposta dice altro, non confermare: rimanda all’autore la scheda che non torna.',
    ifNo: NOT_CHANGE,
    why: 'Da una prestazione pubblica può dipendere la vita quotidiana delle persone: chi la concede, riduce o revoca con un sistema di AI ha più obblighi.',
    examples: {
      yes: 'un sistema che segnala quali beneficiari di un sussidio controllare per chiederne la restituzione',
      no: 'un sistema che risponde alle domande dei clienti su un prodotto commerciale',
    },
    law: 'AI Act, Allegato III, punto 5, lettera a).',
  },
  'E.q.medical_device': {
    title: 'Il software è un dispositivo medico, o ne fa parte, con marcatura CE di classe IIa o superiore?',
    ifYes: 'Il progetto è ad alto rischio come prodotto regolato e segue anche le regole dei dispositivi medici. Se la proposta dice altro, non confermare: rimanda all’autore la scheda che non torna.',
    ifNo: NOT_CHANGE,
    why: 'Quando l’AI è parte di un prodotto già controllato per la sicurezza (come i dispositivi medici), la legge la tratta come ad alto rischio.',
    examples: {
      yes: 'un software marcato CE come dispositivo medico che legge le immagini radiologiche e segnala possibili lesioni al medico',
      no: 'un programma che fissa gli appuntamenti dei pazienti',
    },
    law: 'AI Act, articolo 6, paragrafo 1, e Allegato I (prodotti regolati, tra cui i dispositivi medici).',
  },
  'E.q.job_ads': {
    title: 'Si tratta di annunci di lavoro mostrati a persone scelte, cioè mirati?',
    ifYes: 'Il progetto rientra tra quelli ad alto rischio (lavoro: annunci mirati). Se la proposta dice altro, non confermare: rimanda all’autore la scheda che non torna.',
    ifNo: NOT_CHANGE,
    why: 'Scegliere chi vede un annuncio di lavoro decide chi ha la possibilità di candidarsi.',
    examples: {
      yes: 'una piattaforma che mostra l’offerta di lavoro solo ai profili che ritiene più adatti',
      no: 'l’offerta pubblicata sul sito, uguale per chiunque la apra',
    },
    law: 'AI Act, Allegato III, punto 4, lettera a).',
  },
  'E.q.emotions': {
    title: 'Il punteggio o la segnalazione nascono dal volto, dalla voce o dal comportamento delle persone, per misurarne l’attenzione o lo stato d’animo?',
    ifYes: 'È una possibile pratica vietata: il progetto non può partire così. Non confermare; un’eventuale eccezione (motivi medici o di sicurezza) la valuta Compliance con il legale.',
    ifNo: NOT_CHANGE,
    prohibited: true,
    why: 'Riconoscere le emozioni di chi lavora o studia è vietato, salvo motivi medici o di sicurezza.',
    examples: {
      yes: 'un sistema che dal tono di voce degli operatori del call center misura quanto sono stressati',
      no: 'un sistema che trascrive le parole della chiamata, senza giudicare lo stato d’animo',
    },
    law: 'AI Act, articolo 5, paragrafo 1, lettera f).',
    checkWithLawyer: true,
  },
  'E.q.exception_6_3': {
    title: 'Il sistema decide o valuta le persone, o prepara soltanto il lavoro di chi decide? E l’eccezione è messa per iscritto (dal fornitore o da voi)?',
    labels: { yes: 'Decide o valuta le persone', no: 'Prepara soltanto il lavoro' },
    ifYes: 'L’eccezione non vale: il progetto è ad alto rischio. Se la proposta dice altro, non confermare: rimanda all’autore la scheda che non torna.',
    ifNo: 'L’eccezione può valere, se è messa per iscritto: scrivi da chi e dove.',
    detailRequiredOn: 'no',
    detailLabel: 'L’eccezione è messa per iscritto? Da chi (fornitore o voi)?',
    why: 'Un sistema che lavora in un’area sensibile può non essere ad alto rischio solo se non decide né valuta le persone, e chi lo sostiene lo deve documentare.',
    examples: {
      yes: 'un programma che dà un voto ai candidati',
      no: 'un programma che riordina i documenti di una pratica senza esprimere giudizi sulla persona',
    },
    law: 'AI Act, articolo 6, paragrafi 3 e 4.',
    checkWithLawyer: true,
  },
  'E.q.texts_on_sensitive': {
    title: 'Il testo prodotto (per esempio il riassunto di un CV o di una pratica) serve a scegliere, valutare o dare la precedenza a queste persone?',
    ifYes: 'Rimanda all’autore la scheda «a che cosa serve il risultato»: un testo che serve a scegliere o valutare persone cambia l’inquadramento.',
    ifNo: NOT_CHANGE,
    why: 'Anche un semplice riassunto, se serve a scegliere tra persone, pesa sulla decisione.',
    examples: {
      yes: 'il riassunto dei CV che la selezionatrice usa per decidere chi chiamare',
      no: 'il riassunto dei CV che serve solo ad archiviarli',
    },
    law: 'AI Act, articolo 6 e Allegato III (ad esempio il punto 4 per il lavoro).',
  },
  'E.q.art5_check': {
    title: 'Il racconto conferma che il sistema fa davvero l’uso vietato indicato tra i motivi qui sopra?',
    ifYes: 'Il possibile uso vietato è confermato: il progetto non può partire così. Decidi se l’uso non si avvia o va sospeso.',
    ifNo: 'Il racconto dice altro: rimanda all’autore la scheda che non torna, con la frase del racconto.',
    prohibited: true,
    why: 'Il Wizard si ferma su un sospetto calcolato dalle risposte: è una persona che legge il racconto a dire se il sospetto è fondato.',
    examples: {
      yes: 'le risposte parlano di «capire le emozioni» e il racconto dice che il sistema misura l’umore dei dipendenti dalle telecamere',
      no: 'le risposte parlano di «capire le emozioni», ma il racconto descrive solo un riassunto delle chiamate',
    },
    law: 'AI Act, articolo 5 (pratiche vietate).',
    checkWithLawyer: true,
  },
  'E.q.art5_exception': {
    title: 'Vale un’eccezione prevista dalla legge (per esempio motivi medici o di sicurezza, nel caso delle emozioni)?',
    ifYes: 'Scrivi quale eccezione e perché: la valuti con il legale prima di decidere.',
    ifNo: 'Nessuna eccezione: resta il possibile uso vietato.',
    detailRequiredOn: 'yes',
    detailLabel: 'Quale eccezione, e da che cosa risulta?',
    yesIsAlarm: false,
    why: 'Alcuni divieti hanno eccezioni strette: non le decide chi compila, le valuta Compliance con il legale.',
    examples: {
      yes: 'un sistema che rileva la sonnolenza dei conducenti per la loro sicurezza',
      no: 'un sistema che misura l’umore dei venditori per decidere i premi',
    },
    law: 'AI Act, articolo 5 (eccezioni previste nelle singole lettere).',
    checkWithLawyer: true,
  },
  'E.q.art5_bis_conditions': {
    title: 'Per i contenuti intimi o sessuali generati o modificati dal sistema: valgono davvero le condizioni del divieto (le trovi per intero in «Perché conta»)?',
    ifYes: 'Il divieto si applica: il progetto non può partire così.',
    ifNo: 'Il divieto non si applica per queste condizioni: scrivi perché, la valutazione resta da fare con il legale.',
    detailRequiredOn: 'no',
    detailLabel: 'Perché le condizioni non valgono?',
    prohibited: true,
    why: 'Il divieto vale solo a certe condizioni (scopo previsto, risultato prevedibile senza misure di sicurezza adeguate): vanno verificate una per una.',
    examples: {
      yes: 'un generatore di immagini senza filtri che produce facilmente immagini intime di persone reali',
      no: 'un generatore di immagini con filtri che bloccano i contenuti intimi e le immagini di persone reali',
    },
    law: 'AI Act, articolo 5, paragrafo 1, lettere b bis) e b ter), e paragrafi 1 bis e 1 ter (testo consolidato verificato il 4/12/2026).',
    checkWithLawyer: true,
  },
  'E.q.merged_lines': {
    title: 'Le risposte valgono per tutte le righe che l’autore ha unito come passaggi dello stesso lavoro?',
    ifYes: 'Le righe si possono tenere insieme: questo punto non cambia la proposta.',
    ifNo: 'Rimanda all’autore la scheda «Sono passaggi dello stesso lavoro o lavori diversi?»: una riga va trattata a parte.',
    yesIsAlarm: false,
    why: 'Se una delle righe riguarda persone, decisioni su persone o un’area sensibile, unirla alle altre può nascondere un obbligo.',
    examples: {
      yes: 'trascrivere le chiamate e poi riassumerle per l’archivio: sono passaggi dello stesso lavoro',
      no: 'trascrivere le chiamate e poi dare un voto agli operatori: sono lavori diversi',
    },
    law: 'AI Act, articolo 6 e Allegato III (ogni uso si classifica per sé).',
  },
};

export function choiceLabel(g: ExamQuestionGuide | undefined, c: ExamChoice): string {
  if (c === 'unclear') return t('Non si capisce dal racconto');
  return g?.labels?.[c] ?? (c === 'yes' ? t('Sì') : t('No'));
}

/** Gli esempi come frase: un caso per ciascuna risposta, nello stesso ordine dei pulsanti. */
export function examplesText(g: ExamQuestionGuide | undefined): string | null {
  if (!g || !g.examples.yes || !g.examples.no) return null;
  return t('si risponde «{yes}» per {yesCase}; «{no}» per {noCase}. Conta che cosa dice il racconto che stai leggendo.', {
    yes: choiceLabel(g, 'yes'),
    yesCase: g.examples.yes,
    no: choiceLabel(g, 'no'),
    noCase: g.examples.no,
  });
}

/** La risposta da salvare: la scelta in parole, più la riga di chi esamina se c'è (il server vuole una frase). */
export function composeAnswer(g: ExamQuestionGuide | undefined, c: ExamChoice, detail: string): string {
  const d = detail.trim();
  const label = choiceLabel(g, c);
  if (d) return `${label}: ${d}`;
  if (c !== 'unclear' && g?.labels?.[c]) return t('{label} (secondo il racconto).', { label });
  if (c === 'yes') return t('{label}, dal racconto risulta.', { label });
  if (c === 'no') return t('{label}, dal racconto non risulta.', { label });
  return `${label}.`;
}

/** Legge una risposta registrata: quale scelta (se è stata data con la risposta guidata). */
export function choiceOf(g: ExamQuestionGuide | undefined, answer: string): ExamChoice | null {
  const a = answer.trim().toLowerCase();
  // risposte registrate in una lingua o nell'altra: si riconoscono entrambe
  if (a.startsWith('non si capisce') || a.startsWith(choiceLabel(g, 'unclear').toLowerCase())) return 'unclear';
  const yes = choiceLabel(g, 'yes').toLowerCase();
  const no = choiceLabel(g, 'no').toLowerCase();
  if (a.startsWith(yes) || (!g?.labels?.yes && a.startsWith('sì'))) return 'yes';
  if (a.startsWith(no)) return 'no';
  return null;
}

/** La risposta chiede di non confermare (rimandare o fermare)? */
export function answerAsksToStop(g: ExamQuestionGuide | undefined, c: ExamChoice | null): boolean {
  if (!c) return false;
  if (c === 'unclear') return true;
  if (!g || g.soft) return false;
  return c === (g.yesIsAlarm === false ? 'no' : 'yes');
}

/** Titolo semplice della domanda: dal server (0.3.5) o dalla riserva per le banche vecchie. */
export function plainQuestion(q: ServerExamQuestion): string {
  return guideOf(q).title;
}

/** Riserva: riconosce una domanda dal testo vecchio del server (attività create prima della 0.3.5, che mandano solo il testo). */
export function plainFromServerText(text: string): string {
  const low = text.trim().toLowerCase();
  for (const [code, needle] of Object.entries(SERVER_START)) if (low.startsWith(needle)) return LEGACY_EXAM_GUIDES[code].title;
  return text;
}

/** Inizio del testo VECCHIO del server per ogni domanda (prima della 0.3.5): serve solo a riconoscerla. */
const SERVER_START: Record<string, string> = {
  'E.q.creditworthiness': 'rate, depositi, cauzioni',
  'E.q.manipulation': 'il sistema può sfruttare',
  'E.q.decides': 'il risultato serve a decidere qualcosa',
  'E.q.no_people': 'nel racconto il sistema lavora su pratiche',
  'E.q.other_people': 'chi sono le «altre persone»',
  'E.q.public_benefit': 'è una prestazione pubblica',
  'E.q.medical_device': 'il software è un dispositivo medico',
  'E.q.job_ads': 'si tratta di annunci di lavoro',
  'E.q.emotions': 'il punteggio o la segnalazione si ricavano',
  'E.q.exception_6_3': 'l’eccezione è documentata',
  'E.q.texts_on_sensitive': 'il testo prodotto',
  'E.q.art5_check': 'il racconto conferma che il sistema',
  'E.q.art5_exception': 'c’è un’eccezione prevista',
  'E.q.art5_bis_conditions': 'lettere b bis)',
  'E.q.merged_lines': 'le risposte valgono per tutte le righe',
};
