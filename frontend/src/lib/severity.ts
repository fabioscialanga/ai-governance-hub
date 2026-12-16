/**
 * Gravità di un incidente dalle tre risposte della classificazione (doc 09-mvp2/01 §1.2).
 * La gravità vera la calcola il server; qui serve solo all'anteprima mentre si risponde
 * e al motore dei dati simulati, con la stessa regola.
 */
import { t } from '../i18n';

export type Severity = 's1' | 's2' | 's3' | 's4';
export type Answer3 = 'yes' | 'no' | 'to_assess';

export const SEVERITY_LABEL: Record<Severity, string> = {
  s1: t('S1 – critica'),
  s2: t('S2 – alta'),
  s3: t('S3 – media'),
  s4: t('S4 – bassa'),
};

/** Le tre domande sulla gravità: ogni risposta ha un esempio concreto, per chi non è esperto. */
export const HARM_OPTIONS = [
  { value: 1, label: t('Nessun effetto sulle persone'), example: t('una risposta sbagliata che nessuno ha usato') },
  { value: 2, label: t('Disagio o errore facile da correggere'), example: t('una data di consegna sbagliata, corretta con una telefonata') },
  { value: 3, label: t('Danno concreto: una decisione sbagliata con conseguenze'), example: t('una pratica respinta per errore') },
  { value: 4, label: t('Danno grave a salute, sicurezza o diritti'), example: t('un credito o una cura negati a chi ne aveva diritto') },
];
export const EXTENT_OPTIONS = [
  { value: 1, label: t('Un caso'), example: t('un solo cliente') },
  { value: 2, label: t('Pochi (fino a 50)'), example: t('una ventina di richieste') },
  { value: 3, label: t('Molti (fino a 1.000) o un’intera categoria di persone'), example: t('tutte le candidature con titolo estero') },
  { value: 4, label: t('Oltre 1.000 o non si sa'), example: t('tutti gli utenti del servizio') },
];
export const REVERSIBILITY_OPTIONS = [
  { value: 1, label: t('Già rimediato'), example: t('le risposte sono già state corrette') },
  { value: 2, label: t('Sì, in breve'), example: t('basta un messaggio con l’informazione giusta') },
  { value: 3, label: t('Sì, ma con fatica o costi per le persone'), example: t('le persone devono rifare una domanda o pagare spese') },
  { value: 4, label: t('No'), example: t('una decisione già presa che non si può annullare') },
];

const RANK: Record<Severity, number> = { s1: 4, s2: 3, s3: 2, s4: 1 };
/** Più alto = più grave (S1 è la più grave). */
export const severityRank = (s: Severity | null | undefined) => (s ? RANK[s] : 0);

const HARM_WORDS: Record<number, string> = {
  1: t('nessun effetto sulle persone'),
  2: t('disagio per le persone'),
  3: t('danno concreto per le persone'),
  4: t('danno grave per le persone'),
};

export interface SeverityInput {
  harmLevel: number | null;
  extent: number | null;
  reversibility: number | null;
  seriousIncidentCandidate?: Answer3 | null;
  personalDataBreach?: Answer3 | null;
  art26_5Risk?: 'yes' | 'no' | null;
}

/** null finché mancano le tre risposte. */
export function computeSeverity(i: SeverityInput): { value: Severity; explanation: string } | null {
  if (!i.harmLevel || !i.extent || !i.reversibility) return null;
  let grade = i.harmLevel;
  const raisedBy: string[] = [];
  if (i.extent >= 3) raisedBy.push(t('molte persone coinvolte'));
  if (i.reversibility >= 3) raisedBy.push(t('difficile da rimediare'));
  if (raisedBy.length) grade = Math.min(4, grade + 1);
  let value = `s${5 - grade}` as Severity;
  let why = HARM_WORDS[i.harmLevel];
  if (raisedBy.length && grade > i.harmLevel) why += t(', ma {reasons} (si alza di un livello)', { reasons: raisedBy.join(t(' e ')) });
  if (i.seriousIncidentCandidate === 'yes' || i.seriousIncidentCandidate === 'to_assess') {
    value = 's1';
    why = i.seriousIncidentCandidate === 'yes' ? t('potrebbe essere un incidente grave secondo l’AI Act') : t('non è escluso che sia un incidente grave secondo l’AI Act (da valutare)');
  } else if (i.art26_5Risk === 'yes') {
    value = 's1';
    why = t('il sistema presenta un rischio anche usandolo secondo le istruzioni (art. 26(5) AI Act)');
  } else if (i.personalDataBreach === 'yes' && (value === 's3' || value === 's4')) {
    value = 's2';
    why = t('sono coinvolti dati personali (violazione di dati: almeno S2)');
  }
  return { value, explanation: t('{label}. Perché: {why}.', { label: SEVERITY_LABEL[value], why }) };
}

/** Politica incidenti predefinita (valori proposti, doc 01 §2). Il server usa quella approvata dal tenant. */
export const DEFAULT_POLICY = {
  containmentHours: { s1: 8, s2: 24, s3: 5 * 24, s4: null } as Record<Severity, number | null>,
  minLevel: { s1: 'c2', s2: 'c1', s3: 'c0', s4: 'none' } as Record<Severity, string>,
  closureDays: { s1: 30, s2: 45, s3: 60, s4: 90 } as Record<Severity, number>,
  observationDays: { s1: 30, s2: 30, s3: 14, s4: 0 } as Record<Severity, number>,
  triageHours: { yes: 2, unknown: 8, no: 24 } as Record<string, number>,
  secondPerson: { s1: true, s2: true, s3: false, s4: false } as Record<Severity, boolean>,
};

export const CONTAINMENT_LEVELS = [
  { level: 'c0', label: t('Osservazione rafforzata'), help: t('Si controllano più spesso gli esiti del sistema.'), strong: false },
  { level: 'c1', label: t('Controllo umano rafforzato'), help: t('Una persona controlla gli esiti prima che abbiano effetto (doppia verifica).'), strong: false },
  { level: 'c2', label: t('Uso ristretto'), help: t('Meno utenti, meno tipi di caso o soglie più prudenti.'), strong: false },
  { level: 'c3', label: t('Funzione disattivata'), help: t('Si spegne una funzione del sistema.'), strong: true },
  { level: 'c4', label: t('Uso sospeso'), help: t('Il sistema non si usa finché non si decide diversamente.'), strong: true },
  { level: 'c5', label: t('Ritorno alla versione precedente'), help: t('Si torna alla versione che funzionava.'), strong: true },
] as const;

export function levelRank(level: string | null | undefined): number {
  if (!level || level === 'none') return -1;
  const n = Number(level.replace(/^c/, ''));
  return Number.isFinite(n) ? n : -1;
}

export function levelLabel(level: string | null | undefined): string {
  if (!level || level === 'none') return t('nessuna misura');
  return CONTAINMENT_LEVELS.find((l) => l.level === level)?.label ?? level;
}
