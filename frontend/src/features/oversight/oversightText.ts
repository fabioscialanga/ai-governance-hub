import { ApiError, errorMessage } from '../../api/client';
import { REVERSIBILITY_OPTIONS } from '../../lib/severity';
import { locale, t } from '../../i18n';

/** Testi del presidio «Sorveglianza umana» che il server non manda (le frasi di stato arrivano già pronte). */

export const EFFECT_OPTIONS = [
  { value: 'legal_or_similar', label: t('Effetti giuridici o simili'), example: t('esclude da una selezione, nega un servizio o un credito') },
  { value: 'significant', label: t('Effetti rilevanti'), example: t('cambia l’ordine in cui le persone vengono considerate') },
  { value: 'minor', label: t('Effetti minori'), example: t('risposte informative') },
] as const;

/** Stessa scala 1–4 del triage degli incidenti, con il primo gradino detto per una decisione. */
export const REVERSIBILITY = REVERSIBILITY_OPTIONS.map((o) => (o.value === 1 ? { value: 1, label: t('Sì, subito e senza costi') } : o));

export const SUBJECT_OPTIONS = [
  { value: 'other', label: t('Altro') },
  { value: 'employment', label: t('Il rapporto di lavoro di dipendenti o collaboratori') },
  { value: 'consumer_credit', label: t('Il credito ai consumatori') },
] as const;

export const MODEL_CARDS = [
  { value: 'in_the_loop', title: t('Nel ciclo'), text: t('Una persona esamina ogni caso prima dell’effetto.') },
  { value: 'sampling', title: 'A campione', text: t('Si controlla una parte dei casi, dopo.') },
  { value: 'mixed', title: t('Misto'), text: t('Alcuni casi sempre, gli altri a campione, gli incerti sempre.') },
] as const;

export const ROLE_OPTIONS = [
  { value: 'primary_reviewer', label: t('Revisore') },
  { value: 'second_reviewer', label: t('Secondo revisore (doppia validazione)') },
  { value: 'escalation_authority', label: t('Decide sui casi rinviati') },
] as const;

export const TIER_TEXT: Record<string, string> = { all: t('tutti i casi'), threshold: t('casi sopra soglia'), sample: t('campione'), uncertainty: t('casi incerti') };

export const POWERS = [t('conferma'), t('modifica'), t('annulla'), t('sospende')] as const;

export const RESULT_TEXT: Record<string, string> = { satisfied: t('Sì'), partial: t('In parte'), not_satisfied: t('No') };

export const CONDITION_TITLE: Record<string, string> = { competence: t('Competenza'), authority: t('Autorità'), time_and_load: t('Tempo'), traceability: t('Tracciatura') };

/** Le quattro domande (§2.4), se il server non manda ancora una valutazione. */
export const CONDITION_QUESTIONS: [string, string][] = [
  ['competence', t('Chi controlla conosce il dominio, i limiti del sistema e il rischio di fidarsi troppo?')],
  ['authority', t('Chi controlla può cambiare l’esito senza chiedere permesso, e senza conseguenze peggiori che se conferma?')],
  ['time_and_load', t('Chi controlla ha davvero il tempo per esaminare ogni caso?')],
  ['traceability', t('Restano traccia dell’esito proposto, della decisione e del perché?')],
];

export const DISABLE_TEXT: Record<string, string> = { yes: t('sì'), no: t('no'), unknown: t('non si sa') };

export const LEVEL_TEXT: Record<string, string> = { alarm: t('Allarme'), attention: t('Da tenere d’occhio'), todo: t('Da fare'), ok: t('In regola') };

/** "2026-10" → "ottobre 2026" */
export function periodText(p: string | null | undefined, withYear = true): string {
  if (!p || !/^\d{4}-\d{2}$/.test(p)) return p ?? '';
  return new Intl.DateTimeFormat(locale(), withYear ? { month: 'long', year: 'numeric', timeZone: 'UTC' } : { month: 'long', timeZone: 'UTC' }).format(new Date(`${p}-15T12:00:00Z`));
}

/** 0.0032 → "0,3%" */
export function rateText(x: number | null | undefined): string {
  if (x === null || x === undefined) return '—';
  return `${new Intl.NumberFormat(locale(), { maximumFractionDigits: 1 }).format(Number((x * 100).toFixed(1)))}%`;
}

/** Oggi (AAAA-MM-GG) nel fuso Europe/Rome, come lo calcola il server (sorv-0.2.0, S.12 punto 11). */
export function romeToday(d = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
}

function monthsBack(n: number): string {
  const [y, m] = romeToday().split('-').map(Number);
  const x = new Date(Date.UTC(y, m - 1 - n, 15));
  return `${x.getUTCFullYear()}-${String(x.getUTCMonth() + 1).padStart(2, '0')}`;
}

/** Ultimo mese chiuso, per il campo «Periodo» (giorno di Roma). */
export function lastClosedMonth(): string {
  return monthsBack(1);
}

/** Quanti mesi chiusi indietro si possono caricare (sorv-0.2.1, T-176). */
export const METRICS_MAX_MONTHS_BACK = 24;

/**
 * Primo mese caricabile (sorv-0.2.1, T-176): al più 24 mesi chiusi indietro e mai prima dell'entrata in esercizio
 * dell'impiego (`activationDate`), se registrata. Stessa regola del server.
 */
export function firstUploadMonth(activationDate?: string | null): string {
  const floor = monthsBack(METRICS_MAX_MONTHS_BACK);
  const act = activationDate && /^\d{4}-\d{2}/.test(activationDate) ? activationDate.slice(0, 7) : null;
  return act && act > floor ? act : floor;
}

const UNMET_TEXT: Record<string, string> = {
  described: t('descrivi dove si forma la decisione, chi ne riceve l’effetto, che effetto ha e se si può rimediare'),
  category: t('conferma la categoria con una motivazione'),
  model_consistent: t('per le categorie A e D ogni caso va esaminato prima dell’effetto'),
  tiers: t('descrivi le tre fasce del controllo misto'),
  holder: t('indica chi può sospendere e se il sistema si può spegnere'),
  reviewers: t('assegna almeno un revisore (con la doppia validazione, due persone diverse)'),
  assessed: t('valuta tutte e quattro le condizioni, ciascuna con un riscontro'),
};

/** "209715200" → "200 MB"; "5368709120" → "5 GB" */
function bytesText(n: unknown): string | null {
  if (typeof n !== 'number' || !Number.isFinite(n) || n <= 0) return null;
  const gb = n / 1024 ** 3;
  if (gb >= 1) return `${new Intl.NumberFormat(locale(), { maximumFractionDigits: 1 }).format(Number(gb.toFixed(1)))} GB`;
  return `${Math.round(n / 1024 ** 2)} MB`;
}

/**
 * Separazione dei compiti (sorv-0.2.1, T-174): conta chiunque abbia lavorato alla versione in preparazione, non solo
 * l'ultimo che ha salvato. La frase dice perché e chi può farlo al posto tuo.
 */
export function oversightSodText(rule: unknown): string {
  if (rule === 'SoD-OVS-1') {
    return t('Non puoi verificare tu le quattro condizioni: hai lavorato al progetto di questo controllo (anche solo salvandolo una volta) oppure sei responsabile dell’impiego. Chi verifica deve essere indipendente da chi ha progettato: la verifica la fa un’altra persona di Compliance o di Security.');
  }
  if (rule === 'SoD-OVS-2') {
    return t('Non puoi approvare tu questo controllo: in questa versione hai contribuito a progettarlo o a verificarlo, oppure sei responsabile dell’impiego. Lo approva una persona che non ci ha lavorato.');
  }
  return t('Non puoi farlo tu: chi ha progettato o verificato il controllo, o è responsabile dell’impiego, non lo verifica né lo approva.');
}

/** Messaggio chiaro per gli errori del presidio. */
export function oversightError(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.code === 'GATE_NOT_SATISFIED' && Array.isArray(err.details.unmet)) {
      const parts = (err.details.unmet as { key?: string; label?: string }[]).map((u) => UNMET_TEXT[u.key ?? ''] ?? u.label ?? '');
      return t('Non ancora: {parts}.', { parts: parts.join('; ') });
    }
    if (err.code === 'CATEGORY_A_NOT_REDUCIBLE') return t('Per le decisioni di categoria A e D ogni caso va esaminato da una persona prima dell’effetto: niente campione né soglie.');
    if (err.code === 'SAME_PERSON_DOUBLE_VALIDATION') return t('Primo e secondo revisore devono essere due persone diverse.');
    if (err.code === 'SEGREGATION_OF_DUTIES') return oversightSodText(err.details.rule);
    // sorv-0.2.1 (T-175): un incarico si chiude o si accorcia, non si riapre né si allunga
    if (err.code === 'ASSIGNMENT_CLOSED') return t('Questo incarico è già chiuso e non si riapre. Per incaricare di nuovo la persona usa «Assegna una persona»: nasce un incarico nuovo.');
    if (err.code === 'ASSIGNMENT_END_NOT_EXTENDABLE') return t('La fine di un incarico si può solo anticipare, non spostare più avanti. Per prolungarlo usa «Assegna una persona» e crea un incarico nuovo.');
    if (err.code === 'VALIDATION_ERROR' && err.details.field === 'validUntil') return t('La fine dell’incarico non può essere nel passato (al più presto oggi) né prima dell’inizio. Ricarica la pagina e riprova.');
    if (err.code === 'UPLOAD_QUOTA_EXCEEDED') {
      const files = typeof err.details.maxFiles === 'number' ? err.details.maxFiles.toLocaleString(locale()) : null;
      const size = bytesText(err.details.maxBytes);
      const limit = files && size ? t(' (al massimo {files} file e {size})', { files, size }) : '';
      return err.details.scope === 'tenant'
        ? t('L’organizzazione ha esaurito lo spazio per i documenti della sorveglianza{limit}: il documento non è stato caricato. Chiedi all’amministratore della piattaforma.', { limit })
        : t('Hai caricato troppi documenti nelle ultime 24 ore{limit}: questo non è stato caricato. Riprova domani, oppure chiedi a un collega di caricarlo.', { limit });
    }
    if (err.code === 'VALIDATION_ERROR' && err.details.field === 'period' && /troppo vecchio|too old/i.test(err.message)) return `${err.message} ${t('Scegli un mese più recente.')}`;
    if (err.code === 'TIME_DATA_BASIS_MISSING') return t('Per caricare i tempi registra prima la base: chi è informato e perché.');
    if (err.code === 'OVERSIGHT_NOT_REQUIRED') return t('Questo impiego non decide su persone: non serve un controllo umano specifico.');
    // sorv-0.2.2: al più 5 versioni dei dati dello stesso mese
    if (err.code === 'METRICS_VERSION_LIMIT') {
      const max = typeof err.details.maxVersions === 'number' ? err.details.maxVersions : 5;
      const per = typeof err.details.period === 'string' ? t(' di {period}', { period: periodText(err.details.period) }) : t(' di questo mese');
      return t('I dati{per} sono già stati caricati {max} volte, il massimo: questa versione non è stata salvata. Se servono altre correzioni, chiedi al CAIO di valutarle.', { per, max });
    }
    if (err.code === 'POINT_LOCKED') return t('Questo passo è già chiuso: la pagina è stata aggiornata.');
    if (err.code === 'POINT_NOT_APPROVED') return t('I dati si caricano solo quando il controllo è approvato.');
    if (err.code === 'MODULE_INACTIVE') return t('Il presidio Sorveglianza umana non è attivo per la tua organizzazione.');
    if (err.code === 'WORKFLOW_STATE_CHANGED') return t('Nel frattempo il punto è passato a un altro passo: ricarica la pagina.');
    if (err.status === 413 || err.code === 'PAYLOAD_TOO_LARGE') return t('Il file è troppo grande: il CSV dei dati mensili può essere al massimo di 512 KB.');
    if (err.code === 'FORBIDDEN') return err.message || t('Il tuo ruolo non può fare questa operazione.');
    if (err.code === 'VALIDATION_ERROR' && err.details.field === 'columns' && Array.isArray(err.details.columns)) {
      return `${err.message} ${t('Il file non è stato importato: correggi l’intestazione e riprova.')}`;
    }
    if (err.code === 'VALIDATION_ERROR') return err.message;
  }
  return errorMessage(err);
}
