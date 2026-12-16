/**
 * Glossario unico: le parole che la piattaforma usa, ciascuna spiegata in una riga. I testi a schermo usano questi
 * termini e non i vecchi sinonimi (elenco `RETIRED`). Dove c'entra una norma, il significato è da verificare con un
 * legale.
 */
import { getLang, t } from '../i18n';

export interface GlossaryEntry {
  term: string;
  /** Una riga, in parole semplici. */
  meaning: string;
  /** Parole che non usiamo più al suo posto. */
  instead?: string[];
}

export const GLOSSARY: Record<string, GlossaryEntry> = {
  impiego: { term: t('Impiego dell’AI'), meaning: t('Un uso concreto di un sistema AI nell’organizzazione: che cosa fa, per chi, con quali dati.'), instead: ['sistema (quando si intende l’uso)'] },
  responsabile: { term: t('Responsabile d’impiego'), meaning: t('La persona che risponde di un impiego: lo descrive, ne porta le prove e segue i problemi.'), instead: ['system owner'] },
  caio: { term: t('CAIO'), meaning: t('Chi guida il governo dell’AI: decide le priorità, assegna i responsabili e risponde al vertice.') },
  vertice: { term: t('Vertice'), meaning: t('La direzione (consiglio o amministratori) che riceve le relazioni e prende le decisioni che le spettano.'), instead: ['board'] },
  acquisti: { term: t('Acquisti'), meaning: t('Chi gestisce i fornitori: contratti, verifiche, contestazioni e rinnovi.'), instead: ['procurement'] },
  presidio: { term: t('Presidio'), meaning: t('Un’area di regole che si può attivare, per esempio Incidenti, Fornitori o Sorveglianza umana.') },
  prova: { term: t('Prova (documento)'), meaning: t('Ciò che si carica per dimostrare che un controllo funziona; la approva una persona diversa da chi la carica.'), instead: ['evidenza'] },
  controllo: { term: t('Controllo'), meaning: t('Una regola da rispettare su un impiego, con le prove che lo dimostrano.') },
  incidente: { term: t('Incidente'), meaning: t('Un problema causato o toccato da un impiego dell’AI: si classifica, si contiene, se ne cercano le cause.') },
  contenimento: { term: t('Misura di contenimento'), meaning: t('Ciò che si fa subito per limitare il danno, dalla più leggera (più controlli) alla più forte (uso sospeso).') },
  verifica: { term: t('Verifica indipendente'), meaning: t('Un controllo fatto da chi non ha costruito né gestito l’impiego, per vedere se le regole funzionano davvero.'), instead: ['audit'] },
  rilievo: { term: t('Rilievo'), meaning: t('Un problema trovato in una verifica, con l’azione che lo risolve.') },
  parte: { term: t('Parte in causa'), meaning: t('Chi è coinvolto in una decisione (per esempio ne è responsabile) e quindi non la prende: decide un’altra persona.') },
  secondo: { term: t('Secondo fattore'), meaning: t('Il codice generato dal telefono che serve, oltre alla password, per entrare.') },
  nonAutorizzato: { term: t('Uso non autorizzato'), meaning: t('Uno strumento AI usato senza autorizzazione: si segnala per capire il bisogno, non per punire.'), instead: ['shadow AI'] },
};

/** Vecchi sinonimi da non mostrare più nei testi a schermo (fuori da nomi propri e citazioni di legge). */
export const RETIRED: { word: RegExp; use: string }[] = [
  { word: /\bevidenz[ae]\b/i, use: 'prova / documento' },
  { word: /\bboard\b/i, use: 'vertice' },
  { word: /\bsystem owner\b/i, use: 'responsabile d’impiego' },
  { word: /\bprocurement\b/i, use: 'Acquisti' },
  { word: /\baudit\b/i, use: 'verifica' },
  { word: /\bshadow AI\b/i, use: 'uso non autorizzato' },
  // M18: il gergo che il revisore ha trovato a schermo
  { word: /\bowner\b/i, use: 'responsabile' },
  { word: /\bchange\b/i, use: 'modifica / che cosa è cambiato' },
  { word: /\bworkflow\b/i, use: 'percorso' },
  { word: /\bNavigator\b/, use: 'assistente' },
  { word: /\bscreening\b/i, use: 'prima verifica' },
  { word: /\bSLA\b/, use: 'livelli di servizio' },
  { word: /SHA-256/, use: '(solo nei dettagli tecnici)' },
  { word: /\btenant\b/i, use: 'spazio riservato all’azienda' },
];

/** Spiegazione breve da mostrare al passaggio del mouse (attributo title). */
export const meaningOf = (key: keyof typeof GLOSSARY) => `${GLOSSARY[key].term}: ${GLOSSARY[key].meaning}`;

/**
 * Testi del server con i vecchi sinonimi, nell'attesa che li cambi il server: si mostrano con le parole del glossario.
 * Solo sostituzioni sicure (stessa cosa detta con la parola nuova); le parole scritte dalle persone non si toccano.
 */
const ARTICLE_F: Record<string, string> = { il: 'la', un: 'una', del: 'della', al: 'alla', dal: 'dalla', nel: 'nella', sul: 'sulla' };
/**
 * Applica una ripulitura solo FUORI dalle citazioni («…», "…", “…”): dentro ci sono testi scritti dalle persone
 * (titoli delle prove, nomi, motivazioni) incastonati nelle frasi del server, e quelli si mostrano identici.
 */
export function outsideQuotes(s: string, fn: (part: string) => string): string {
  const re = /«[^»]*»|"[^"]*"|“[^”]*”/g;
  let out = '';
  let last = 0;
  for (const m of s.matchAll(re)) {
    out += fn(s.slice(last, m.index)) + m[0];
    last = (m.index ?? 0) + m[0].length;
  }
  return out + fn(s.slice(last));
}

/**
 * Parole ritirate nei testi GENERATI dal server. Mai su testi scritti dalle persone (titoli e note delle prove,
 * motivazioni, racconti, nomi) né sulle voci della Storia: quelli si mostrano come sono stati scritti.
 */
export function retireWords(s: string): string {
  // solo per l'italiano: in inglese il testo resta com'è
  if (getLang() === 'en') return s;
  return outsideQuotes(s, retireWordsIn);
}

function retireWordsIn(s: string): string {
  const ELIDED: Record<string, string> = { l: 'la', dell: 'della', all: 'alla', nell: 'nella', sull: 'sulla', dall: 'dalla', un: 'una' };
  return s
    // «l’evidenza» → «la prova» (niente «l’prova»)
    .replace(/\b(l|dell|all|nell|sull|dall|un)['’]evidenza\b/gi, (_m, p: string) => {
      const w = ELIDED[p.toLowerCase()];
      return `${p[0] === p[0].toUpperCase() ? w.charAt(0).toUpperCase() + w.slice(1) : w} prova`;
    })
    .replace(/\bEvidenza\b/g, 'Prova')
    .replace(/\bevidenza\b/g, 'prova')
    .replace(/\bEvidenze\b/g, 'Prove')
    .replace(/\bevidenze\b/g, 'prove')
    // «Controlli ed evidenze» → «Controlli e prove» (la «d» era per la vocale di «evidenze»)
    .replace(/\b([Ee])d (prova|prove|Prova|Prove)\b/g, '$1 $2')
    // un nome solo, quello del server (0.9.9): «Relazione al vertice»
    .replace(/\bReport al (?:board|vertice)\b/g, 'Relazione al vertice')
    .replace(/\b(il|un|del|al|dal|nel|sul) report al (?:board|vertice)\b/gi, (_m, p: string) => `${ARTICLE_F[p.toLowerCase()] ?? p} relazione al vertice`)
    // il server (0.9.9) cambia il nome ma non l'articolo: «la bozza del relazione al vertice»
    .replace(/\b(il|un|del|al|dal|nel|sul) relazione al vertice\b/gi, (_m, p: string) => `${ARTICLE_F[p.toLowerCase()] ?? p} relazione al vertice`)
    .replace(/\b(al|del|dal|nel) board\b/g, (_m, p: string) => `${p} vertice`)
    .replace(/\bil board\b/g, 'il vertice')
    .replace(/\bIl board\b/g, 'Il vertice')
    .replace(/\bboard\b/g, 'vertice')
    .replace(/\s*\(Shadow AI\)/g, '')
    .replace(/\bShadow AI\b/g, 'Usi non autorizzati')
    // M18: gergo dei percorsi e dei ruoli
    .replace(/\bEvento di change\b/g, 'Che cosa è cambiato')
    .replace(/\bevento di change\b/g, 'che cosa è cambiato')
    .replace(/\b(di|del) change\b/gi, (_m, p: string) => `${p} modifica`.replace(/^del modifica$/i, 'della modifica'))
    .replace(/\bChange\b/g, 'Modifica')
    .replace(/\bchange\b/g, 'modifica')
    .replace(/\bSystem owner\b/g, 'Responsabile dell’impiego')
    .replace(/\bsystem owner\b/g, 'responsabile dell’impiego')
    .replace(/\bdell['’]owner\b/g, 'del responsabile')
    .replace(/\ball['’]owner\b/g, 'al responsabile')
    .replace(/\bL['’]owner\b/g, 'Il responsabile')
    .replace(/\bl['’]owner\b/g, 'il responsabile')
    .replace(/\bOwner\b/g, 'Responsabile')
    .replace(/\bowner\b/g, 'responsabile')
    .replace(/\bworkflow di onboarding\b/g, 'percorso di ingresso')
    .replace(/\bWorkflow\b/g, 'Percorso')
    .replace(/\bworkflow\b/g, 'percorso')
    .replace(/\b(del|al|dal) Navigator\b/g, (_m, p: string) => `${p === 'del' ? 'dell’' : p === 'al' ? 'all’' : 'dall’'}assistente`)
    .replace(/\bNavigator\b/g, 'assistente')
    .replace(/\b(Completare|completare) lo screening DPIA\b/g, (_m, v: string) => `${v === 'Completare' ? 'Capire' : 'capire'} se serve la valutazione d’impatto privacy (DPIA)`)
    .replace(/\blo screening DPIA\b/g, 'la verifica se serve la valutazione d’impatto privacy (DPIA)')
    .replace(/\bscreening DPIA\b/g, 'verifica se serve la valutazione d’impatto privacy (DPIA)')
    .replace(/\bscreening delle candidature\b/g, 'prima selezione delle candidature')
    .replace(/\blo screening\b/g, 'la prima verifica')
    .replace(/\bscreening\b/g, 'prima verifica')
    .replace(/\bstorico SLA\b/g, 'storico dei livelli di servizio')
    .replace(/\bSLA\b/g, 'livelli di servizio')
    .replace(/\s*\(tenant aziendale\)/g, ' (spazio riservato all’azienda)');
}

/** La prima volta che compare, la sigla DPIA si spiega (le volte dopo resta la sigla). */
export function explainDpiaOnce(s: string): string {
  if (getLang() === 'en') return /impact assessment/i.test(s) ? s : s.replace(/\bDPIA\b/, 'data protection impact assessment (DPIA)');
  if (/valutazione d[’']impatto/i.test(s)) return s;
  return s.replace(/\bDPIA\b/, 'valutazione d’impatto privacy (DPIA)');
}

/** Come `explainDpiaOnce` per un titolo: non dentro le virgolette «…» (sono titoli scritti dalle persone, restano identici). */
export function explainDpiaInTitle(v: string): string {
  const parts = v.split(/(«[^»]*»)/);
  let done = false;
  return parts
    .map((p) => {
      if (done || p.startsWith('«') || !/\bDPIA\b/.test(p)) return p;
      done = true;
      return explainDpiaOnce(p);
    })
    .join('');
}
