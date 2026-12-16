import { outsideQuotes } from '../../lib/glossary';
import { ApiError, errorMessage } from '../../api/client';
import { mediumDate } from '../../lib/format';
import { getLang, t } from '../../i18n';

/** Date ISO nei testi del server («entro il 2026-12-08») in forma leggibile («entro l’8 dic 2026»). */
export function readableDates(text: string): string {
  return text
    .replace(/\bil (\d{4}-\d{2}-\d{2})\b/g, (_m, d: string) => (/^\d{4}-\d{2}-0?[18]$|^\d{4}-\d{2}-11$/.test(d) ? `l’${mediumDate(d)}` : `il ${mediumDate(d)}`)) // i18n-ok: forme italiane dei testi del server
    .replace(/\b\d{4}-\d{2}-\d{2}\b/g, (d) => mediumDate(d));
}

/**
 * Testi delle regole del server in parole semplici, senza cambiarne il senso:
 * «persone identificabili (clienti: punteggio)» → «persone identificabili (riguarda i clienti, che ricevono un punteggio)»;
 * «Ti avviso io» → «Ti avvisiamo» (la piattaforma parla sempre al plurale).
 */
export function plainServerText(text: string): string {
  // solo fuori dalle citazioni: titoli e racconti delle persone restano identici
  return outsideQuotes(text, plainServerTextIn);
}
function plainServerTextIn(text: string): string {
  // i testi del server in inglese non hanno queste forme italiane: solo il contatore cambia nome
  if (getLang() !== 'it') return text.replace(/^Question (\d+) of about (\d+)/, 'Card $1 of about $2');
  return text
    .replace(/\(([a-zà-ù ]{3,40}): ([a-zà-ù ]{3,40})\)/gi, (_m, who: string, what: string) => `(riguarda ${articled(who.trim())}, che ricevono ${indef(what.trim())})`) // i18n-ok: forme italiane dei testi del server
    .replace(/\bTi avviso io\b/g, 'Ti avvisiamo noi')
    // il contatore conta le schede, e una scheda può avere più domande
    .replace(/^Domanda (\d+) di circa (\d+)/, 'Scheda $1 di circa $2');
}

function articled(w: string): string {
  if (/^(i|gli|le|il|la|lo|l’)\s/i.test(w)) return w;
  return /^[aeiouàèéìòù]/i.test(w) ? `gli ${w}` : /^(s[bcdfgklmnpqrstvz]|z|gn|ps|x|y)/i.test(w) ? `gli ${w}` : /e$/i.test(w) && !/(enti|anti)$/i.test(w) ? `le ${w}` : `i ${w}`; // i18n-ok: forme italiane dei testi del server
}

function indef(w: string): string {
  if (/^(un|una|uno|il|la|lo|i|gli|le)\s/i.test(w)) return w;
  return /a$/i.test(w) ? `una ${w}` : /^(s[bcdfgklmnpqrstvz]|z|gn|ps)/i.test(w) ? `uno ${w}` : `un ${w}`; // i18n-ok: forme italiane dei testi del server
}

/**
 * La frase di stato del server per le schede è «Domanda 6 di circa 14 · Quello che ho capito a destra».
 * La seconda parte dipende dalla larghezza dello schermo: la mostriamo noi, adattata.
 */
export function splitHeadline(h: string): { main: string; hint: string | null } {
  const i = h.indexOf(' · ');
  return i > 0 ? { main: h.slice(0, i), hint: h.slice(i + 3) } : { main: h, hint: null };
}

/** Numeri del server (0.6.3, Z.5): mediana 8 domande, 90° percentile 12, nelle 635 conversazioni di riferimento. */
export const TYPICAL = { questions: '8–10', max: '15', minutes: '5' };

/** Errori del Wizard (W.11) in parole semplici. */
export function wizardError(err: unknown, rowText?: (rowId: string) => string | null): string {
  if (!(err instanceof ApiError)) return errorMessage(err);
  const d = err.details;
  switch (err.code) {
    case 'INVALID_ANSWER': {
      const row = typeof d.rowId === 'string' ? rowText?.(d.rowId) ?? null : null;
      if (d.reason === 'missing') return row ? t('Manca la risposta a «{q}». Va bene anche «non so».', { q: row }) : t('Manca una risposta: va bene anche «non so».');
      if (d.reason === 'exclusive') return row ? t('«Non so» e «nessuna» non si combinano con altre voci in «{row}».', { row }) : t('«Non so» e «nessuna» non si combinano con altre voci.');
      if (d.reason === 'single') return row ? t('Qui va scelta una sola voce («{row}»).', { row }) : t('Qui va scelta una sola voce.');
      if (d.reason === 'date') return t('La data non è valida: scegline una dal calendario oppure «non so».');
      if (d.reason === 'lines') return t('Scrivi da 2 a 6 righe, una per ciascuna cosa che fa.');
      return row ? t('Una risposta non è stata accettata («{row}»): ricontrolla la scheda.', { row }) : t('Una risposta non è stata accettata: ricontrolla la scheda.');
    }
    case 'WIZARD_SPLIT_DONE':
      return t('Hai già diviso in più lavori: per riunirli serve una sessione nuova.');
    case 'WIZARD_SAME_AS_INVALID':
      return t('Per questo lavoro la scheda chiede cose diverse: rispondi qui sotto.');
    case 'CARD_NOT_DUE':
      return t('Le domande sono cambiate nel frattempo (forse da un’altra finestra): ti mostro quella giusta.');
    case 'WIZARD_STOPPED':
      return t('Le schede sono ferme: le risposte indicano un possibile uso vietato e ora decide Compliance.');
    case 'WIZARD_SESSION_CLOSED':
      return t('Questa sessione è già stata mandata a Compliance o chiusa: non si modifica più.');
    case 'WIZARD_SESSION_LOCKED':
      return t('{message}. Una sola persona alla volta aggiorna un impiego: aspetta che finisca, oppure chiedile di inviare.', { message: err.message });
    case 'PROFILE_INCOMPLETE': {
      const m = Array.isArray(d.missing) ? (d.missing as string[]) : [];
      const words = m.map((x) => (x === 'story' ? t('il racconto') : x === 'title' ? t('il nome del progetto') : x === 'cards' ? t('alcune risposte') : x));
      return words.length ? t('Per mandarla a Compliance mancano: {list}.', { list: words.join(', ') }) : t('Per mandarla a Compliance manca ancora qualcosa.');
    }
    case 'WIZARD_NOT_IN_REVIEW':
      return t('La proposta non è in esame: l’autore non l’ha ancora mandata, oppure è già stata decisa.');
    case 'WIZARD_NO_STORY':
      return t('Manca il racconto: senza racconto non si può registrare la lettura.');
    case 'WIZARD_BANK_RETIRED':
      return t('Le domande di questa sessione appartengono a una versione non più in uso. Apri una nuova sessione: il racconto puoi copiarlo da qui.');
    case 'MODULE_INACTIVE':
      return t('Il Wizard non è attivo per la tua organizzazione: lo attiva il CAIO da «Presidi attivi». Intanto puoi registrare l’impiego a mano dal registro.');
    case 'SEGREGATION_OF_DUTIES':
      return t('Hai compilato tu questa proposta: la lettura del racconto e la conferma spettano a un’altra persona.');
    case 'FORBIDDEN':
      return `${err.message}.`;
    case 'GATE_NOT_SATISFIED':
      return t('Prima di confermare registra «Ho letto il racconto»: è la regola dell’esame in modalità guidata.');
    case 'REPLACEMENT_NOT_PENDING':
      return t('La sostituzione non è più in attesa: qualcuno l’ha già decisa o ritirata.');
    default:
      return errorMessage(err);
  }
}

/** Divide il racconto in frasi, per scegliere quella da citare quando si rimanda una scheda. */
export function sentencesOf(text: string): string[] {
  return (text.match(/[^.!?\n]+[.!?]?/g) ?? []).map((s) => s.trim()).filter((s) => s.length > 3);
}
