/**
 * Invio delle e-mail — testi. Solo modelli fissi scritti qui: nessun testo scritto dalle persone (titoli, motivazioni,
 * racconti del Wizard, nomi di chi segnala), nessun HTML (solo testo semplice). L'avviso dice «hai un avviso» con una
 * categoria generata dal server e il collegamento all'applicazione; i dettagli si leggono solo dopo l'accesso.
 * Oggetto e righe passano da `headerSafe` (niente a capo né caratteri di controllo: nessuna iniezione di intestazioni).
 */
import { textProblems } from '../text/glossary.js';

export type EmailPref = 'urgent' | 'daily' | 'all' | 'none';
export const EMAIL_PREFS: readonly EmailPref[] = ['urgent', 'daily', 'all', 'none'];

export type OutboxKind = 'notification' | 'digest' | 'access_link' | 'forgot_ack' | 'activation_code';
export type RenderInput = {
  kind: OutboxKind;
  event: string;
  urgent: boolean;
  security: boolean;
  linkKind: string | null;
  linkId: string | null;
  params: Record<string, unknown>;
  /** collegamento d'accesso in chiaro (solo `access_link`, decifrato all'invio, mai registrato) */
  secretLink?: string | null;
  pref: EmailPref;
};
export type Rendered = { subject: string; text: string };

const PRODUCT = 'AI Governance Hub';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Una riga sicura per un'intestazione: niente a capo, tabulazioni o caratteri di controllo; spazi compattati; al più `max`. */
export function headerSafe(s: string, max = 150): string {
  // eslint-disable-next-line no-control-regex
  return String(s ?? '').replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').replace(/\s{2,}/g, ' ').trim().slice(0, max);
}

/**
 * Avvisi di SICUREZZA: partono sempre, qualunque sia la preferenza (anche «niente»), e non si possono spegnere.
 * Nomine e ruoli di governo, richieste sulle credenziali, accessi, riattivazioni, ultimo membro di un ruolo, catena
 * del registro alterata. Giro 33: cambi della chiave dell'assistente e della posta in uscita dell'organizzazione.
 */
export function isSecurityEvent(event: string): boolean {
  return (
    event.startsWith('role.') ||
    event.startsWith('auth.') ||
    event === 'user.role_changed' ||
    event === 'user.governance_reactivated' ||
    event === 'user.last_of_role_disabled' ||
    event === 'assistant.key_changed' ||
    event === 'mail.settings_changed' ||
    /(^|\.)chain/.test(event)
  );
}

/** Categoria dell'avviso, in parole (dal solo tipo di evento: mai dal titolo dell'avviso, che può contenere testi delle persone). */
export function categoryOf(event: string): string {
  if (/(^|\.)chain/.test(event)) return 'un controllo del registro';
  if (event.startsWith('role.') || event.startsWith('auth.') || event.startsWith('user.')) return 'il tuo accesso o i ruoli dell’organizzazione';
  if (event.startsWith('task.')) return 'un’attività';
  if (event.startsWith('incident.') || event.startsWith('obligation.')) return 'un incidente';
  if (event.startsWith('action.')) return 'un’azione correttiva';
  if (event.startsWith('vendor.')) return 'i fornitori';
  if (event.startsWith('audit.') || event.startsWith('finding.')) return 'le verifiche indipendenti';
  if (event.startsWith('wizard.')) return 'il Wizard AI Act';
  if (event.startsWith('decision.')) return 'una decisione';
  if (event.startsWith('oversight.')) return 'la sorveglianza umana';
  if (event.startsWith('job.')) return 'il funzionamento della piattaforma';
  if (event.startsWith('board.')) return 'la relazione al vertice';
  if (event.startsWith('shadow_ai.')) return 'gli usi non autorizzati';
  return 'la piattaforma';
}

/** Pagina dell'applicazione per il collegamento dell'avviso (solo percorsi fissi e identificativi UUID). */
export function appPath(linkKind: string | null, linkId: string | null): string {
  const id = linkId && UUID.test(linkId) ? linkId : null;
  if (!id) return '/';
  switch (linkKind) {
    case 'task':
      return `/attivita/${id}`;
    case 'incident':
      return `/incidenti/${id}`;
    case 'action':
      return `/azioni/${id}`;
    case 'vendor':
      return `/fornitori/${id}`;
    case 'vendor_assessment':
    case 'vendor_dispute':
    case 'contract':
      return `/fornitori/apri/${linkKind}/${id}`;
    case 'wizard_session':
      return `/wizard/${id}`;
    default:
      return '/';
  }
}

const PREF_TEXT: Record<EmailPref, string> = {
  urgent: 'solo le cose urgenti',
  daily: 'un riepilogo al giorno',
  all: 'tutti gli avvisi',
  none: 'nessun avviso per e-mail',
};

function why(pref: EmailPref, security: boolean, base: string): string[] {
  return [
    'Perché ricevi questa e-mail: hai un accesso alla piattaforma ' + PRODUCT + ' della tua organizzazione' +
      (security
        ? ' e questo è un avviso di sicurezza sul tuo accesso o sui ruoli: questi avvisi arrivano sempre.'
        : ` e hai scelto di ricevere per e-mail ${PREF_TEXT[pref]}.`),
    `Puoi cambiare la scelta da «Il mio accesso»: ${base}/il-mio-accesso`,
    'Se non ti aspettavi questa e-mail, non aprire collegamenti e avvisa chi amministra gli accessi.',
  ];
}

const fmtDate = (v: unknown) => {
  const d = new Date(String(v ?? ''));
  return Number.isNaN(d.getTime()) ? null : d.toLocaleString('it-IT', { timeZone: 'Europe/Rome', day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' });
};

/** Compone oggetto e testo. `base` = APP_BASE_URL (configurazione), mai dalla richiesta. */
export function render(i: RenderInput, base: string): Rendered {
  const lines: string[] = ['Ciao,', ''];
  let subject: string;
  if (i.kind === 'access_link' && i.params.selfService === true && i.params.purpose !== 'invite') {
    // giro 34: collegamento chiesto dalla persona stessa con «Password dimenticata?» (modalità predefinita)
    const until = fmtDate(i.params.expiresAt);
    subject = 'Il collegamento per scegliere una nuova password';
    lines.push(
      `hai chiesto di scegliere una nuova password per il tuo accesso alla piattaforma ${PRODUCT}. Sceglila da questo collegamento:`,
      '',
      i.secretLink ?? `${base}/accedi`,
      '',
      `Il collegamento vale una volta sola${until ? ` e fino al ${until}` : ''}. Non inoltrarlo a nessuno: chi lo ha può scegliere la password al posto tuo. Dopo la nuova password ti servirà comunque il secondo fattore, se l’hai attivato.`,
      'Se è scaduto, chiedine un altro dalla pagina «Password dimenticata?».',
      '',
      'Perché ricevi questa e-mail: qualcuno ha scritto il tuo indirizzo nella pagina «Password dimenticata?». Se non sei stato tu, non aprire il collegamento: la tua password non cambia. Se capita di nuovo, avvisa chi amministra gli accessi.',
    );
  } else if (i.kind === 'access_link') {
    const invite = i.params.purpose === 'invite';
    const until = fmtDate(i.params.expiresAt);
    subject = invite ? 'Il tuo invito ad accedere' : 'Il collegamento per scegliere una nuova password';
    lines.push(
      invite
        ? `la tua organizzazione ti ha dato un accesso alla piattaforma ${PRODUCT}. Per attivarlo scegli la tua password da questo collegamento:`
        : `è stato preparato per te un collegamento per scegliere una nuova password della piattaforma ${PRODUCT}:`,
      '',
      i.secretLink ?? `${base}/accedi`,
      '',
      `Il collegamento vale una volta sola${until ? ` e fino al ${until}` : ''}. Non inoltrarlo a nessuno: chi lo ha può scegliere la password al posto tuo.`,
      invite ? 'Se è scaduto, chiedi un nuovo invito a chi amministra gli accessi.' : 'Se è scaduto, chiedine un altro a chi amministra gli accessi.',
      '',
      'Perché ricevi questa e-mail: chi amministra gli accessi della tua organizzazione ha chiesto un collegamento per il tuo accesso (per i ruoli di governo, con la conferma di una seconda persona).',
      'Se non ti aspettavi questa e-mail, non aprire il collegamento e avvisa chi amministra gli accessi.',
    );
  } else if (i.kind === 'activation_code') {
    // giro 27 (T-235): metà della consegna a conoscenza divisa; il collegamento lo consegna di persona chi ha confermato
    const until = fmtDate(i.params.expiresAt);
    subject = 'Il tuo codice di attivazione';
    lines.push(
      `per riattivare il tuo accesso alla piattaforma ${PRODUCT} ti servono due cose: il collegamento che ti consegna di persona chi ha confermato la tua nomina e questo codice di attivazione:`,
      '',
      i.secretLink ?? '(codice non disponibile)',
      '',
      `Il codice vale una volta sola${until ? ` e fino al ${until}` : ''}, insieme a quel collegamento. Non darlo a nessuno, nemmeno a chi ti consegna il collegamento: chi li ha entrambi può scegliere la password al posto tuo.`,
      'Dopo 5 codici sbagliati il collegamento si annulla e serve una nuova consegna.',
      '',
      'Perché ricevi questa e-mail: le tue credenziali sono state azzerate quando hai ricevuto un ruolo di governo o l’amministrazione degli accessi, perché erano passate da altre persone.',
      'Se non ti aspettavi questa e-mail, avvisa chi amministra gli accessi.',
    );
  } else if (i.kind === 'forgot_ack') {
    subject = 'Abbiamo ricevuto la tua richiesta di una nuova password';
    lines.push(
      `abbiamo ricevuto una richiesta di nuova password per il tuo accesso alla piattaforma ${PRODUCT}.`,
      'Chi amministra gli accessi della tua organizzazione la vede e ti manderà un collegamento per scegliere la nuova password (per i ruoli di governo serve anche la conferma di una seconda persona).',
      '',
      'Perché ricevi questa e-mail: qualcuno ha scritto il tuo indirizzo nella pagina «Password dimenticata?». Se non sei stato tu, non devi fare niente: la tua password non cambia; se capita di nuovo, avvisa chi amministra gli accessi.',
    );
  } else if (i.kind === 'digest') {
    const n = Math.max(0, Math.min(9999, Number(i.params.count) || 0));
    subject = `Riepilogo del giorno: ${n} ${n === 1 ? 'nuovo avviso' : 'nuovi avvisi'}`;
    lines.push(`nella piattaforma ${PRODUCT} hai ${n} ${n === 1 ? 'nuovo avviso' : 'nuovi avvisi'} dall’ultimo riepilogo.`, '', 'Li leggi dopo l’accesso:', `${base}/`, '', 'Per sicurezza questa e-mail non riporta i dettagli: li trovi solo nella piattaforma.', '', ...why(i.pref, false, base));
  } else {
    const cat = categoryOf(i.event);
    subject = `${i.urgent ? 'Urgente: ' : ''}${i.event.startsWith('task.') ? 'hai un’attività' : 'hai un nuovo avviso'} su ${cat}`;
    subject = subject.charAt(0).toUpperCase() + subject.slice(1);
    lines.push(
      `nella piattaforma ${PRODUCT} hai ${i.event.startsWith('task.') ? 'un’attività' : 'un nuovo avviso'} su ${cat}${i.urgent ? ': è urgente, guardalo appena puoi' : ''}.`,
      '',
      'Lo leggi dopo l’accesso:',
      `${base}${appPath(i.linkKind, i.linkId)}`,
      '',
      'Per sicurezza questa e-mail non riporta i dettagli: li trovi solo nella piattaforma.',
      '',
      ...why(i.pref, i.security, base),
    );
  }
  lines.push('', `— ${PRODUCT} (messaggio automatico: non rispondere)`);
  return { subject: headerSafe(`[${PRODUCT}] ${subject}`), text: lines.map((l) => l.replace(/\r/g, '')).join('\r\n') };
}

/** Controllo dei testi (glossario) sui modelli: usato dai test. */
export const renderProblems = (r: Rendered) => [...textProblems(r.subject), ...textProblems(r.text)];
