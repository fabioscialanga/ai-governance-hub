import type { TaskCondition, TaskListItem } from '../../api/types';
import { getLang } from '../../i18n';
import { lowerFirst } from '../../lib/format';
import { plainTask } from '../system/NextStep';

/** I dati del dettaglio che arricchiscono la storia (nell'elenco mancano: la frase si compone senza). */
export type NarrativeTask = TaskListItem & {
  facts?: { label: string; value: string; raw?: string | null }[];
  conditions?: TaskCondition[];
};

export interface Ctx {
  task: NarrativeTask;
  /** il nome dell'impiego (o null) */
  subject: string | null;
  /** il nome della decisione sotto controllo, quando il server lo dà nel contesto */
  point: string | null;
  /** il mese a cui si riferisce l'attività («novembre 2026»), se si ricava */
  period: string | null;
}

export interface Story {
  /** che cosa devi fare, in una frase che segue «{impiego}: » (imperativo: «decidi se fermare…») */
  mine: (c: Ctx) => string;
  /** la stessa attività vista da chi aspetta un altro: «classificare la gravità dell’incidente» (se manca: il titolo del server) */
  theirs?: (c: Ctx) => string;
  /** la storia vista da chi aspetta un altro (se manca vale `story`) */
  theirStory?: (c: Ctx) => string;
  /** perché conta, una riga (anche per chi aspetta) */
  why?: (c: Ctx) => string;
  /** vero: se il server dice già che cosa succede se nessuno agisce (con le date), vale la sua frase e non la nostra */
  serverWhyFirst?: boolean;
  /** che cosa sta succedendo, al massimo due righe */
  story?: (c: Ctx) => string;
  /** «Cosa devi fare» con la scelta concreta (se manca: il testo della tabella del dettaglio) */
  todo?: (c: Ctx) => string;
  /** il verbo del pulsante principale */
  verb: (c: Ctx) => string;
  /** minuti, se ha senso una stima */
  minutes?: number;
  /** dove porta il pulsante principale (null = la pagina dell'attività ha già il suo pulsante) */
  href?: (task: NarrativeTask) => string | null;
  /** nel dettaglio: i «fatti» del server restano (rietichettati) o si nascondono perché la storia li dice già */
  facts?: 'show' | 'hide';
  /** nel dettaglio: l'elenco «Cosa serve per completare» si nasconde (lo dice già «Cosa devi fare») */
  quietConditions?: boolean;
}

export const quoted = (s: string) => `«${s}»`;

// i18n-ok: tabella dei verbi italiani irregolari alla seconda persona dell'imperativo
const IRREGULAR: Record<string, string> = { dare: 'dai', capire: 'capisci', finire: 'finisci', definire: 'definisci' };

/**
 * «Avviare la preparazione del rinnovo» → «avvia la preparazione del rinnovo». Solo per l'italiano e solo per i titoli del
 * server che cominciano con un infinito; altrimenti il titolo resta com'è (con la prima lettera minuscola).
 */
export function imperative(title: string): string {
  const s = plainTask(title);
  if (getLang() !== 'it') return lowerFirst(s);
  const m = /^([A-Za-zÀ-ÿ]+?)(are|ere|ire)\b(.*)$/s.exec(s);
  if (!m) return lowerFirst(s);
  const whole = `${m[1]}${m[2]}`.toLowerCase();
  const stem = m[1].toLowerCase();
  let verb: string;
  if (IRREGULAR[whole]) verb = IRREGULAR[whole];
  else if (m[2] === 'are') verb = `${stem}a`;
  else verb = stem.endsWith('i') ? stem : `${stem}i`; // «scegliere» → «scegli», «decidere» → «decidi»
  return `${verb}${m[3]}`;
}

/** Il titolo del server in imperativo («decidi sul rilievo: …»). */
export const ownTitle = (c: Ctx) => imperative(c.task.summaryTitle ?? c.task.title);

/** Il primo testo tra virgolette nel titolo del server («Possibile uso vietato: decidere su «X»» → X). */
export function quotedInTitle(task: NarrativeTask): string | null {
  const m = /[«"“](.+?)[»"”]/.exec(task.title);
  return m ? m[1] : null;
}

/** Il fornitore, quando il server lo mette nel contesto («Fornitore · Altavela AI · SmartHub Assist»). */
export function vendorOf(task: NarrativeTask): string | null {
  const parts = (task.context ?? '').split(' · ');
  return parts.length >= 2 && /^(Fornitore|Vendor)$/i.test(parts[0].trim()) ? parts[1].trim() || null : null;
}
