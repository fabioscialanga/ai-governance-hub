/**
 * «Che cos'è e che cosa deve contenere»: una spiegazione breve per ogni tipo di documento atteso dai controlli
 * (codici EVT-… del catalogo). Testi originali, in parole semplici: indicano il minimo utile, non sostituiscono
 * il parere di chi approva. I riferimenti di legge restano «da verificare con un legale».
 */
import { t } from '../../i18n';

export interface DocGuide {
  /** a che cosa serve, in una frase */
  purpose: string;
  /** 3–5 cose che il documento deve contenere */
  contents: string[];
}

/** Formati accettati dal server per le evidenze e dimensione massima predefinita (MAX_UPLOAD_BYTES). */
export const UPLOAD_FORMATS = t('PDF, DOCX, XLSX, PNG, JPEG, TXT o CSV');
export const UPLOAD_MAX_MB = 25;

/** Chi approva: il server affida la revisione a Compliance (o al CAIO), mai a chi ha caricato il documento. */
export const WHO_APPROVES = t('Una persona di Compliance (o il CAIO), sempre diversa da chi carica il documento.');

export const DOC_GUIDE: Record<string, DocGuide> = {
  'EVT-REGISTRY-RECORD': {
    purpose: t('Conferma che l’impiego è censito nel registro con dati completi e verificati.'),
    contents: [t('A che cosa serve l’impiego e chi lo usa'), t('Chi ne è responsabile'), t('Quali dati tratta e da dove arrivano'), t('Data della conferma e chi l’ha fatta')],
  },
  'EVT-CLASSIFICATION-MEMO': {
    purpose: t('Spiega perché l’impiego rientra in una certa categoria dell’AI Act e con quale ruolo.'),
    contents: [t('La categoria scelta e il ruolo (fornitore, utilizzatore…)'), t('Le ragioni, in poche righe'), t('I casi esclusi e perché'), t('Chi ha proposto la classificazione e quando')],
  },
  'EVT-RISK-ASSESSMENT': {
    purpose: t('Descrive che cosa può andare storto con l’impiego e come si riduce il rischio.'),
    contents: [t('I rischi principali per persone e organizzazione'), t('Le misure adottate per ciascuno'), t('Il rischio che resta dopo le misure'), t('Chi accetta il rischio residuo')],
  },
  'EVT-LITERACY-PLAN': {
    purpose: t('Mostra come le persone che usano o controllano l’AI vengono formate.'),
    contents: [t('Chi deve essere formato, per ruolo'), t('Che cosa impara ciascun ruolo'), t('Quando si fa la formazione e come si verifica'), t('Ogni quanto si ripete')],
  },
  'EVT-PROHIBITED-SCREENING': {
    purpose: t('Verifica che l’impiego non ricada tra gli usi dell’AI vietati dalla legge.'),
    contents: [t('Le pratiche vietate considerate, una per una'), t('Per ciascuna: sì o no, con il motivo'), t('Chi ha fatto la verifica e quando')],
  },
  'EVT-ROLE-ASSESSMENT': {
    purpose: t('Stabilisce se l’organizzazione è solo utilizzatrice o diventa anche fornitrice del sistema.'),
    contents: [t('Che cosa fa l’organizzazione con il sistema (lo usa, lo modifica, lo rivende…)'), t('Le modifiche fatte al sistema, se ci sono'), t('La conclusione sul ruolo e il motivo')],
  },
  'EVT-OVERSIGHT-LOG': {
    purpose: t('Registra gli interventi delle persone che controllano le decisioni dell’AI.'),
    contents: [t('Data e caso esaminato'), t('Che cosa ha proposto l’AI e che cosa si è deciso'), t('Se l’esito è stato cambiato e perché'), t('Chi ha esaminato')],
  },
  'EVT-OVERSIGHT-ASSIGNMENT': {
    purpose: t('Indica chi controlla le decisioni dell’AI e con quali poteri.'),
    contents: [t('Nomi o ruoli dei supervisori'), t('Che cosa possono fare (fermare, correggere, segnalare)'), t('La formazione ricevuta'), t('Da quando vale la nomina')],
  },
  'EVT-TEST-REPORT': {
    purpose: t('Riporta le prove fatte sul sistema e i risultati ottenuti.'),
    contents: [t('Che cosa è stato provato e con quali casi'), t('I risultati, anche quelli negativi'), t('Le soglie considerate accettabili'), t('Data delle prove e chi le ha fatte')],
  },
  'EVT-MONITORING-REPORT': {
    purpose: t('Racconta come sta funzionando il sistema nel tempo, dopo la messa in uso.'),
    contents: [t('Il periodo osservato'), t('Gli indicatori seguiti e i loro valori'), t('Problemi o segnalazioni ricevute'), t('Le azioni decise')],
  },
  'EVT-LOG-RETENTION': {
    purpose: t('Spiega quali registrazioni automatiche del sistema si conservano e per quanto.'),
    contents: [t('Quali eventi vengono registrati'), t('Dove sono conservati e chi può leggerli'), t('Per quanto tempo'), t('Come si recuperano in caso di verifica')],
  },
  'EVT-INSTRUCTIONS-FOR-USE': {
    purpose: t('Le istruzioni del fornitore su come usare il sistema in modo corretto.'),
    contents: [t('A che cosa serve il sistema e a che cosa no'), t('I limiti noti e le prestazioni attese'), t('Come deve intervenire una persona'), t('Versione del sistema a cui si riferiscono')],
  },
  'EVT-UI-NOTICE': {
    purpose: t('Mostra come si avvisano le persone che stanno usando un’AI.'),
    contents: [t('Il testo dell’avviso'), t('Dove e quando compare (con un’immagine dello schermo)'), t('A quali utenti è rivolto')],
  },
  'EVT-CONTENT-MARKING-TEST': {
    purpose: t('Prova che i contenuti generati dall’AI sono riconoscibili come tali.'),
    contents: [t('Come vengono marcati i contenuti'), t('Le prove fatte e i risultati'), t('I casi in cui la marcatura non funziona')],
  },
  'EVT-FRIA': {
    purpose: t('Valuta l’effetto dell’impiego sui diritti delle persone coinvolte.'),
    contents: [t('Chi è coinvolto e in che modo'), t('I rischi per i loro diritti'), t('Le misure di tutela e di sorveglianza'), t('Come le persone possono contestare una decisione')],
  },
  'EVT-DPIA': {
    purpose: t('Valuta i rischi per i dati personali prima di trattarli con l’AI.'),
    contents: [t('Quali dati personali, di chi e perché'), t('Necessità e proporzionalità del trattamento'), t('I rischi per le persone'), t('Le misure per ridurli e il parere del DPO, se c’è')],
  },
  'EVT-SECURITY-ASSESSMENT': {
    purpose: t('Verifica che il sistema e i suoi dati siano protetti da attacchi e abusi.'),
    contents: [t('Le minacce considerate'), t('Le misure di sicurezza in atto'), t('Le vulnerabilità aperte e quando si chiudono'), t('Chi ha fatto la valutazione')],
  },
  'EVT-LEGAL-BASIS-ASSESSMENT': {
    purpose: t('Spiega su quale base giuridica si trattano i dati personali.'),
    contents: [t('La base scelta e il motivo'), t('Le categorie di dati e di persone'), t('Eventuali dati particolari e la condizione che li consente')],
  },
  'EVT-BREACH-PROCEDURE': {
    purpose: t('Dice che cosa fare se i dati personali vengono persi o esposti.'),
    contents: [t('Come ci si accorge del problema'), t('Chi decide e in quanto tempo'), t('Chi va avvisato (autorità, persone coinvolte)'), t('Come si registra l’accaduto')],
  },
  'EVT-DPA': {
    purpose: t('Il contratto con il fornitore che tratta dati personali per conto dell’organizzazione.'),
    contents: [t('Quali dati tratta il fornitore e per quale scopo'), t('Le misure di sicurezza promesse'), t('I sub-fornitori e dove stanno i dati'), t('Che cosa succede ai dati a fine contratto')],
  },
  'EVT-PRIVACY-NOTICE': {
    purpose: t('L’informativa che spiega alle persone come vengono usati i loro dati.'),
    contents: [t('Chi tratta i dati e come contattarlo'), t('Perché e per quanto tempo'), t('Che l’AI è coinvolta e in che modo'), t('I diritti delle persone')],
  },
  'EVT-PRIVACY-BY-DESIGN': {
    purpose: t('Mostra come la protezione dei dati è stata pensata fin dalla progettazione.'),
    contents: [t('I dati ridotti al minimo necessario'), t('Le impostazioni predefinite più protettive'), t('Pseudonimi, cifratura o altre misure adottate')],
  },
  'EVT-ROPA-ENTRY': {
    purpose: t('La voce del registro dei trattamenti che riguarda questo impiego.'),
    contents: [t('Finalità e categorie di dati'), t('Destinatari e trasferimenti'), t('Tempi di conservazione'), t('Misure di sicurezza')],
  },
  'EVT-AFFECTED-PERSON-NOTICE': {
    purpose: t('L’avviso alle persone su cui l’AI aiuta a prendere decisioni.'),
    contents: [t('Il testo dell’avviso'), t('Quando e come viene dato'), t('Come chiedere spiegazioni o l’intervento di una persona')],
  },
  'EVT-INPUT-DATA-CHECK': {
    purpose: t('Verifica che i dati forniti al sistema siano adatti allo scopo.'),
    contents: [t('Da dove arrivano i dati'), t('I controlli fatti su qualità e rappresentatività'), t('I problemi trovati e come sono stati risolti')],
  },
  'EVT-EXPLANATION-PROCEDURE': {
    purpose: t('Spiega come si risponde a chi chiede perché è stata presa una decisione.'),
    contents: [t('Come si riceve la richiesta'), t('Chi risponde e in quanto tempo'), t('Che cosa contiene la spiegazione')],
  },
};

/** Spiegazione del documento: dal catalogo dei tipi, altrimenti una generica che usa la descrizione del controllo. */
export function guideFor(kind: string | null | undefined, controlTitle: string | null, expected: string | null): DocGuide {
  const g = kind ? DOC_GUIDE[kind] : undefined;
  if (g) return g;
  return {
    purpose: controlTitle ? t('Prova che la misura «{title}» è in atto e funziona.', { title: controlTitle }) : t('Prova che l’obbligo è rispettato.'),
    contents: [
      expected ? t('Che cosa si aspetta il controllo: «{expected}»', { expected }) : t('Che cosa è stato fatto, in concreto'),
      t('Data e periodo a cui si riferisce'),
      t('Chi l’ha preparato'),
    ],
  };
}
