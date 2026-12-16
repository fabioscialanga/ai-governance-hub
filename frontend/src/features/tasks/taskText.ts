import type { TaskListItem } from '../../api/types';
import { countdown } from '../../lib/countdown';
import { daysUntil, lowerFirst, onDate } from '../../lib/format';
import { plainTask } from '../system/NextStep';
import { t } from '../../i18n';
import { quoted, type Ctx, type NarrativeTask, type Story } from './taskStoryKit';
import { MORE_STORIES } from './taskStories';

export type { NarrativeTask } from './taskStoryKit';

/** Che cosa: il titolo breve, senza codici interni (il testo del server, per le attività che non conosciamo). */
function serverWhat(t: TaskListItem): string {
  const s = plainTask(t.summaryTitle ?? t.title);
  return `${s.charAt(0).toUpperCase()}${s.slice(1)}`;
}

/* ------------------------------------------------------------------------------------------------------------------
 * G1 · La storia di un'attività, scritta una volta sola per tipo (categoria).
 *
 * Da una riga del server (`category`, impiego, nome della decisione, mese, assegnatario) si compongono: il titolo
 * «{impiego}: {che cosa devi fare}», il perché conta (una riga), la storia (al massimo due righe), «Cosa devi fare»,
 * il verbo del pulsante, una stima del tempo e la pagina a cui porta il pulsante.
 * Per aggiungere un tipo (o un altro ruolo) basta una voce in STORIES (qui) o in MORE_STORIES (taskStories.ts).
 * Dove il tipo non è nella tabella resta il testo del server, come prima.
 * ---------------------------------------------------------------------------------------------------------------- */

const MONTH = /\b(gennaio|febbraio|marzo|aprile|maggio|giugno|luglio|agosto|settembre|ottobre|novembre|dicembre)\s+\d{4}\b/i; // i18n-ok: riconosce il mese nel testo italiano del server

function periodOf(task: NarrativeTask): string | null {
  const f = task.facts?.find((x) => x.raw && /^\d{4}-\d{2}$/.test(x.raw));
  if (f) return f.value;
  return MONTH.exec(task.title)?.[0].toLowerCase() ?? null;
}

/** «Sorveglianza umana · Selezione CV · Scarto automatico dei candidati» → la terza parte (il nome della decisione). */
function pointOf(task: NarrativeTask): string | null {
  const parts = (task.context ?? '').split(' · ');
  return parts.length >= 3 ? parts[parts.length - 1].trim() || null : null;
}

const monthWord = (period: string | null) => (period ? period.split(' ')[0] : null);

/** «Mancano: finalità, tipologia, fornitore.» → «finalità, tipologia, fornitore» (testo del server, nel dettaglio). */
function missingOf(task: NarrativeTask): string | null {
  const c = task.conditions?.find((x) => !x.satisfied && x.detail && /^Mancano:/i.test(x.detail));
  return c?.detail ? c.detail.replace(/^Mancano:\s*/i, '').replace(/\.\s*$/, '') : null;
}

const pointHref = (task: NarrativeTask) => (task.decisionPointId ? `/sorveglianza/punti/${task.decisionPointId}` : null);

const STORIES: Record<string, Story> = {
  ...MORE_STORIES,
  // Sorveglianza umana · i numeri del mese dicono che il controllo forse non è reale
  oversight_alarm: {
    mine: (c) => (c.point ? t('decidi se fermare {point}', { point: quoted(c.point) }) : t('decidi se fermare una decisione presa dal sistema')),
    why: () => t('Finché nessuno decide, la decisione continua a essere presa con un controllo che forse è solo di facciata.'),
    story: (c) =>
      t('Il sistema prende da solo una decisione che riguarda delle persone. Una persona dovrebbe ricontrollarla, ma i dati di {period} dicono che lo fa troppo in fretta.', {
        period: c.period ?? t('questo mese'),
      }),
    todo: () => t('Guardare i numeri e scrivere la tua valutazione: conviene fermare questa decisione automatica finché non si chiarisce, oppure lasciarla attiva? In ogni caso spiega perché.'),
    verb: () => t('Guarda i numeri e decidi'),
    minutes: 5,
    href: pointHref,
    facts: 'show',
  },
  // Sorveglianza umana · il caricamento mensile dei numeri
  oversight_metrics: {
    mine: (c) => (c.period ? t('carica i numeri di {period}', { period: c.period }) : t('carica i numeri dell’ultimo mese')),
    why: () => t('Senza questi numeri non si vede se chi esamina controlla davvero o approva e basta.'),
    story: (c) =>
      c.point
        ? t('Ogni mese servono pochi numeri sulle decisioni prese dal sistema per {point}: così si capisce se una persona le controlla davvero.', { point: quoted(c.point) })
        : t('Ogni mese servono pochi numeri sulle decisioni prese dal sistema: così si capisce se una persona le controlla davvero.'),
    todo: () => t('Inserire cinque numeri: quante decisioni in tutto, quante esaminate da una persona, quante prese senza esame, in quanti casi l’esito è stato cambiato e il tempo tipico di un esame.'),
    verb: (c) => (monthWord(c.period) ? t('Carica i dati di {month}', { month: monthWord(c.period) as string }) : t('Carica i dati')),
    minutes: 5,
    href: (task) => (task.decisionPointId ? `/sorveglianza/punti/${task.decisionPointId}?carica=1` : null),
    facts: 'hide',
  },
  // Sorveglianza umana · primo passo: descrivere la decisione
  oversight_identify: {
    mine: (c) => (c.point ? t('descrivi la decisione {point}', { point: quoted(c.point) }) : t('descrivi una decisione presa dal sistema')),
    why: () => t('Finché non è descritta, non si può decidere come controllarla.'),
    story: () => t('Il sistema prende o prepara decisioni che riguardano delle persone. Prima di metterle sotto controllo va scritto dove nasce la decisione, chi ne subisce l’effetto e quanto è delicata.'),
    todo: () => t('Rispondere a poche domande (che cosa viene deciso, chi ne riceve l’effetto, se un errore si può rimediare) e confermare quanto è delicata, scegliendo la categoria proposta o un’altra.'),
    verb: () => t('Descrivi la decisione'),
    minutes: 10,
    href: pointHref,
    facts: 'hide',
    quietConditions: true,
  },
  // Sorveglianza umana · secondo passo: come si controlla
  oversight_design: {
    mine: (c) => (c.point ? t('scegli come controllare la decisione {point}', { point: quoted(c.point) }) : t('scegli come controllare una decisione presa dal sistema')),
    why: () => t('Finché non è scelto come si controlla, la decisione resta senza un controllo fatto da una persona.'),
    story: () => t('La decisione è descritta. Ora va stabilito chi la ricontrolla, in che modo e chi può fermare tutto se serve.'),
    todo: () => t('Indicare chi esamina i casi, come lo fa e chi ha il potere di fermare la decisione.'),
    verb: () => t('Scegli come controllarla'),
    minutes: 10,
    href: pointHref,
    facts: 'hide',
    quietConditions: true,
  },
  // Registro · l'impiego appena aperto aspetta i dati minimi
  onboarding: {
    mine: () => t('completa i dati minimi dell’impiego'),
    why: () => t('Finché mancano, il percorso per mettere in uso questo impiego dell’AI resta fermo.'),
    story: (c) =>
      c.task.currentStep && c.task.totalSteps
        ? t('Stai registrando questo impiego dell’AI nel registro: è il passo {n} di {total}. Servono pochi dati di base per poter andare avanti.', { n: c.task.currentStep, total: c.task.totalSteps })
        : t('Stai registrando questo impiego dell’AI nel registro. Servono pochi dati di base per poter andare avanti.'),
    todo: (c) => {
      const m = missingOf(c.task);
      return m
        ? t('Rispondere alle domande che si aprono. Mancano ancora: {list}. Quello che non sai ancora puoi lasciarlo in sospeso.', { list: m })
        : t('Rispondere alle domande che si aprono: a cosa serve, chi lo fornisce, di che tipo è e quali dati usa. Quello che non sai ancora puoi lasciarlo in sospeso.');
    },
    verb: () => t('Rispondi alle domande'),
    minutes: 10,
    href: (task) => (task.systemId ? `/sistemi/${task.systemId}?rispondi=1` : null),
    facts: 'hide',
    quietConditions: true,
  },
  // Azioni · un lavoro da fare per correggere un problema trovato
  action_todo: {
    mine: (c) => t('esegui l’azione {title}', { title: quoted(lowerFirst(plainTask(c.task.summaryTitle ?? c.task.title))) }),
    theirs: (c) => {
      const early = /^Verifica anticipata dell.effettività:\s*(.+)$/i.exec(plainTask(c.task.title)); // i18n-ok: riconosce il titolo italiano del server
      return early ? t('fare la verifica anticipata per controllare se {what} funziona davvero', { what: quoted(lowerFirst(early[1])) }) : lowerFirst(plainTask(c.task.summaryTitle ?? c.task.title));
    },
    theirStory: (c) =>
      /^Verifica anticipata dell.effettività:/i.test(plainTask(c.task.title)) // i18n-ok: riconosce il titolo italiano del server
        ? t('Una persona indipendente controlla, prima del solito giro, se questo controllo funziona davvero.')
        : t('Un controllo ha trovato un problema e questa azione serve a sistemarlo. Quando sarà fatta, un’altra persona verificherà che abbia funzionato.'),
    why: (c) =>
      /^Verifica anticipata dell.effettività:/i.test(plainTask(c.task.title)) // i18n-ok: riconosce il titolo italiano del server
        ? t('Finché non è fatta, non si sa se questo controllo funziona davvero.')
        : t('Finché non è fatta, il problema che questa azione deve correggere resta aperto.'),
    story: () => t('Un controllo ha trovato un problema e questa azione serve a sistemarlo. Quando l’hai fatta, allega la prova: poi un’altra persona verifica che abbia funzionato.'),
    todo: (c) => {
      const crit = /(?:criterio|si considera fatta quando):\s*(.+)$/i.exec(c.task.summary ?? '');
      return crit ? t('Fare quanto dice il titolo e allegare la prova. Si considera fatta quando: {criterion}', { criterion: lowerFirst(crit[1].replace(/\.\s*$/, '')) + '.' }) : t('Fare quanto dice il titolo e allegare la prova.');
    },
    verb: () => t('Esegui l’azione'),
    href: (task) => (task.actionId ? `/azioni/${task.actionId}` : null),
    facts: 'hide',
  },
  // Wizard · la proposta di classificazione aspetta chi la esamina
  wizard_review: {
    mine: (c) => {
      const rest = /:\s*(.+)$/.exec(c.task.summaryTitle ?? '');
      return rest ? t('esamina la proposta del Wizard: {what}', { what: lowerFirst(rest[1]) }) : t('esamina la proposta del Wizard');
    },
    theirs: () => t('esaminare la proposta di classificazione fatta dal Wizard'),
    why: () => t('Finché nessuno decide, la classificazione resta una proposta e valgono gli obblighi più prudenti.'),
    story: () => t('Il Wizard ha letto il racconto del progetto e propone come classificarlo. Non è definitivo: lo conferma chi esamina, dopo aver letto il racconto.'),
    todo: () => t('Leggere il racconto e confermare o cambiare la classificazione proposta, spiegando perché.'),
    verb: () => t('Esamina la proposta'),
    // il pulsante lo sceglie il dettaglio (la pagina dipende dalla sessione del Wizard)
    href: () => null,
    facts: 'show',
  },
  // Incidenti · il primo passo è capire quanto è grave
  incident_triage: {
    mine: () => t('classifica la gravità dell’incidente e scegli chi lo segue'),
    theirs: () => t('classificare la gravità dell’incidente e nominare chi lo segue'),
    why: () => t('Finché non è classificato, l’incidente non può andare avanti e le comunicazioni dovute restano in sospeso.'),
    story: () => t('È stato segnalato un incidente. Il primo passo è capire quanto è grave e chi lo segue fino alla chiusura.'),
    todo: () => t('Rispondere a poche domande sulla gravità e sulle norme coinvolte, poi indicare chi segue l’incidente.'),
    verb: () => t('Classifica l’incidente'),
    minutes: 5,
    href: (task) => (task.incidentId ? `/incidenti/${task.incidentId}` : null),
    facts: 'hide',
  },
};

/** Tutto ciò che serve per scrivere un'attività in parole comuni. */
export interface TaskNarrative {
  /** «Selezione CV: decidi se fermare «…»» */
  title: string;
  /** il titolo senza l'impiego davanti, con la maiuscola («Decidi se fermare…») */
  what: string;
  subject: string | null;
  /** perché conta, una riga */
  why: string | null;
  /** che cosa è successo, al massimo due righe */
  story: string | null;
  /** «Cosa devi fare» */
  todo: string | null;
  minutes: number | null;
  /** il verbo del pulsante principale */
  verb: string;
  /** dove porta il pulsante principale (null = lo decide il dettaglio) */
  href: string | null;
  facts: 'show' | 'hide';
  quietConditions: boolean;
  /** vero: se il server dice che cosa succede se nessuno agisce, vale la sua frase (qui `why` è la riserva) */
  serverWhyFirst: boolean;
}

const cap = (s: string) => (s ? `${s.charAt(0).toUpperCase()}${s.slice(1)}` : s);

/** Una frase di tempo: «Circa 5 minuti.» */
export function minutesText(n: number): string {
  return t('Circa {n} minuti.', { n });
}

/** True se il tipo di attività è nella tabella. */
export function hasNarrative(task: Pick<TaskListItem, 'category'>): boolean {
  return !!task.category && task.category in STORIES;
}

/**
 * La storia dell'attività, o null se il tipo non è nella tabella (allora resta il testo del server).
 * `waiting`: l'attività è di un altro e tu aspetti (il titolo dice che cosa deve fare, non «fai»).
 */
export function taskNarrative(task: NarrativeTask, opts: { waiting?: boolean } = {}): TaskNarrative | null {
  const def = task.category ? STORIES[task.category] : undefined;
  if (!def) return null;
  const c: Ctx = { task, subject: task.systemShortName ?? task.systemName ?? null, point: pointOf(task), period: periodOf(task) };
  const what = opts.waiting ? (def.theirs ? def.theirs(c) : lowerFirst(plainTask(task.summaryTitle ?? task.title))) : def.mine(c);
  return {
    title: c.subject ? `${c.subject}: ${what}` : cap(what),
    what: cap(what),
    subject: c.subject,
    why: def.why && !(def.serverWhyFirst && task.consequenceIfIgnored) ? def.why(c) : null,
    story: opts.waiting && def.theirStory ? def.theirStory(c) : def.story ? def.story(c) : null,
    todo: def.todo ? def.todo(c) : null,
    minutes: def.minutes ?? null,
    verb: def.verb(c),
    href: def.href ? def.href(task) : null,
    facts: def.facts ?? 'show',
    quietConditions: !!def.quietConditions,
    serverWhyFirst: !!def.serverWhyFirst,
  };
}

/** Che cosa: il titolo, senza codici interni. Con `subject: false` senza l'impiego davanti (quando l'impiego è già scritto accanto). */
export function taskWhat(task: TaskListItem, opts: { waiting?: boolean; subject?: boolean } = {}): string {
  const n = taskNarrative(task, opts);
  if (!n) return serverWhat(task);
  return opts.subject === false ? n.what : n.title;
}

/**
 * Perché: la conseguenza se non si fa (decisioni, dalla dashboard), altrimenti il riepilogo del server in parole semplici.
 * Righe troppo corte o fatte solo di passi («Passo 5 di 8») non dicono il perché: si tralasciano.
 */
export function taskWhy(task: TaskListItem, consequence?: string | null): string | null {
  const n = taskNarrative(task);
  if (n?.serverWhyFirst && consequence) return consequence;
  if (n?.why) return n.why;
  if (consequence) return consequence;
  // via i pezzi che non dicono il perché: passi, codici interni, rimandi di legge (stanno nel dettaglio, dentro «Perché conta»)
  const s = plainTask(task.summary)
    .split(' · ')
    .map((p) => p.trim())
    .filter((p) => p && !/^Passo \d+ di \d+$/.test(p) && !/^[A-Z]{2,5}-\d{4}-\d+$/.test(p) && !/\bart\.\s?\d|\bAllegato\b|\bcriterio:/i.test(p))
    .join(' · ');
  // etichette brevi («Verifica ordinaria», «Bozza del Navigator disponibile») non spiegano il perché
  if (!s || s.split(/\s+/).length < 5) return null;
  return `${s.charAt(0).toUpperCase()}${s.slice(1)}`;
}

/** Entro quando, in parole: «entro il 9 dic», «scaduta il 4 dic», oppure il conto alla rovescia per i termini in ore. */
export function taskWhen(task: TaskListItem): { text: string; urgent: boolean; overdue?: boolean } | null {
  const cd = countdown(task.dueAt);
  if (cd && cd.minutes < 48 * 60) return { text: cd.text, urgent: true, overdue: cd.overdue };
  const iso = task.dueDate ?? task.dueAt;
  if (!iso) return null;
  const d = daysUntil(iso);
  if (d !== null && d < 0) return { text: t('Scaduta {date}', { date: onDate(iso) }), urgent: true, overdue: true };
  return { text: t('Entro {date}', { date: onDate(iso) }), urgent: d !== null && d <= 7 };
}

/** Il verbo del pulsante. */
export function taskVerb(task: TaskListItem, waiting = false): string {
  if (waiting) return t('Vedi a che punto è');
  const n = taskNarrative(task);
  if (n) return n.verb;
  if (task.kind === 'decision') return t('Decidi');
  if (task.kind === 'review') return t('Controlla');
  // UX-07: un verbo che dice che cosa si fa, quando la categoria lo dice
  if (task.category === 'oversight_metrics') return t('Carica i dati');
  if (task.category === 'oversight_alarm') return t('Esamina');
  if (task.category === 'oversight_identify' || task.category === 'oversight_design') return t('Completa');
  if (task.category === 'action_todo') return t('Esegui');
  return t('Apri');
}

/**
 * «Cosa dicono i dati»: il segnale del server riscritto in parole comuni, ricavando i numeri dalla sua frase.
 * Se la frase non è una di quelle note (o i numeri non si riconoscono) resta quella del server.
 */
export function plainSignal(sentence: string): string {
  const s = sentence.trim();
  // i18n-ok: riconoscono le frasi italiane del server (i numeri sono quelli del mese)
  let m = /Tempo d’esame:\s*(\d+)\s*secondi in mediana contro un minimo previsto di\s*(\d+)/i.exec(s);
  if (m) return t('Un esame dura in media {median} secondi; ne servirebbero almeno {min}.', { median: m[1], min: m[2] });
  m = /Tempo d’esame:\s*(\d+)\s*secondi in mediana, appena sopra il minimo di\s*(\d+)/i.exec(s);
  if (m) return t('Un esame dura in media {median} secondi: appena più del minimo di {min}.', { median: m[1], min: m[2] });
  m = /Esiti cambiati dalla persona:\s*([\d.,]+\s?%?)\s*dei casi esaminati, contro un errore noto del sistema del\s*([\d.,]+\s?%?)/i.exec(s);
  if (m) {
    return /conferma quasi sempre/i.test(s)
      ? t('Chi controlla ha cambiato l’esito solo nel {rate} dei casi, mentre il sistema di solito sbaglia nel {known}: conferma quasi tutto.', { rate: m[1].trim(), known: m[2].trim() })
      : t('Chi controlla ha cambiato l’esito nel {rate} dei casi, mentre il sistema di solito sbaglia nel {known}: ci si aspetterebbero più correzioni.', { rate: m[1].trim(), known: m[2].trim() });
  }
  m = /Casi senza esame:\s*(\d+)\s*decisioni prese in automatico/i.exec(s);
  if (m) return t('{n} decisioni sono state prese dal sistema senza che nessuno le guardasse, e per questa categoria ogni caso va esaminato.', { n: m[1] });
  m = /Casi incerti:\s*cambiati\s*([\d.,]+\s?%?)\s*contro\s*([\d.,]+\s?%?)\s*dei casi ordinari/i.exec(s);
  if (m) return t('Sui casi incerti l’esito è cambiato nel {uncertain} dei casi, contro il {ordinary} dei casi normali: sugli incerti ci si aspettano più correzioni.', { uncertain: m[1].trim(), ordinary: m[2].trim() });
  return sentence;
}
