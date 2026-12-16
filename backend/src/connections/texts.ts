/**
 * Collegamenti con altri sistemi — testi generati dal server (contratto §9). I messaggi verso la chat nascono SOLO da
 * questi modelli fissi (SoD-COL-3): nessun testo scritto da persone, nessun nome di persona o di impiego, nessun titolo,
 * racconto o motivazione. Le sole parti variabili sono l'etichetta del presidio (da un elenco chiuso), una data e il
 * collegamento alla piattaforma (`APP_BASE_URL` + `/attivita` o `/incidenti`).
 */
import { MODULE_KEYS, moduleLabel } from '../domain/modules.js';
import { itDayLong } from '../util/clock.js';
import type { ChatProvider } from './config.js';

export type ChatEventKind = 'decision_waiting' | 'deadline_soon' | 'overdue' | 'incident_new';
export const CHAT_EVENT_KINDS: readonly ChatEventKind[] = ['decision_waiting', 'deadline_soon', 'overdue', 'incident_new'];
export type ConnectionStatus = 'draft' | 'awaiting_approval' | 'active' | 'paused' | 'rejected' | 'revoked';

export const EVENT_LABEL: Record<ChatEventKind, string> = {
  decision_waiting: 'C’è una decisione da prendere',
  deadline_soon: 'Una scadenza arriva tra 3 giorni lavorativi',
  overdue: 'Una scadenza è passata',
  incident_new: 'È stato segnalato un incidente da classificare',
};

export const PROVIDER_LABEL: Record<ChatProvider, string> = { teams: 'Microsoft Teams', slack: 'Slack' };

export const STATUS_LABEL: Record<ConnectionStatus, string> = {
  draft: 'Da provare',
  awaiting_approval: 'In attesa di approvazione',
  active: 'Attivo',
  paused: 'In pausa',
  rejected: 'Non approvato',
  revoked: 'Scollegato',
};

const PREFIX = 'AI Governance Hub — ';
export const MAX_TEXT = 400;
export type LinkPath = '/attivita' | '/incidenti';

/** Etichetta del presidio da un elenco chiuso (mai un testo libero). */
export function moduleText(module: string | null | undefined): string {
  return module && MODULE_KEYS.has(module) ? moduleLabel(module) : 'piattaforma';
}

const link = (base: string, path: LinkPath) => `${base}${path}`;
const fit = (s: string) => (s.length <= MAX_TEXT ? s : s.slice(0, MAX_TEXT));

/** Testo esatto di un avviso. `dueDate`: giorno (AAAA-MM-GG) per le decisioni, se c'è. */
export function chatText(kind: ChatEventKind, o: { module?: string | null; dueDate?: string | null; appBaseUrl: string }): { text: string; linkPath: LinkPath } {
  const m = moduleText(o.module);
  switch (kind) {
    case 'decision_waiting': {
      const due = o.dueDate && /^\d{4}-\d{2}-\d{2}$/.test(o.dueDate) ? ` Scadenza: ${itDayLong(o.dueDate)}.` : '';
      return { text: fit(`${PREFIX}C’è una decisione da prendere (${m}).${due} Apri le tue attività: ${link(o.appBaseUrl, '/attivita')}`), linkPath: '/attivita' };
    }
    case 'deadline_soon':
      return { text: fit(`${PREFIX}Una scadenza arriva tra 3 giorni lavorativi (${m}). Apri: ${link(o.appBaseUrl, '/attivita')}`), linkPath: '/attivita' };
    case 'overdue': {
      const path: LinkPath = o.module === 'incidents' ? '/incidenti' : '/attivita';
      return { text: fit(`${PREFIX}Una scadenza è passata (${m}). Apri: ${link(o.appBaseUrl, path)}`), linkPath: path };
    }
    case 'incident_new':
      return { text: fit(`${PREFIX}È stato segnalato un incidente da classificare. Apri: ${link(o.appBaseUrl, '/incidenti')}`), linkPath: '/incidenti' };
  }
}

export const TEST_TEXT = `${PREFIX}Messaggio di prova: il collegamento con questo canale funziona.`;

export const overflowText = (n: number, appBaseUrl: string) => fit(`${PREFIX}Ci sono altre ${n} novità: aprile nella piattaforma. ${link(appBaseUrl, '/attivita')}`);

/** Anteprima esatta del messaggio per la scelta degli avvisi (contratto §10.1, passo 2). */
export function previewText(kind: ChatEventKind, appBaseUrl: string): string {
  return chatText(kind, { module: 'incidents', dueDate: '2026-12-15', appBaseUrl }).text;
}

export function whatHappensNext(status: ConnectionStatus, o: { deciderName?: string | null; deciderRole?: string | null; due?: string | null; pausedReason?: string | null } = {}): string {
  switch (status) {
    case 'draft':
      return 'Invia il messaggio di prova: quando arriva nel canale, chiedi l’approvazione.';
    case 'awaiting_approval':
      return o.deciderName
        ? `${o.deciderName}${o.deciderRole ? ` (${o.deciderRole})` : ''} decide${o.due ? ` entro il ${itDayLong(o.due)}` : ''}. Finché non approva non parte nessun avviso.`
        : 'Decide una persona diversa da chi ha chiesto o modificato il collegamento. Finché non approva non parte nessun avviso.';
    case 'active':
      return 'Gli avvisi scelti partono da soli. Puoi scollegare in qualunque momento.';
    case 'paused':
      return `Tre invii non sono riusciti${o.pausedReason ? ` (${o.pausedReason})` : ''}: controlla l’indirizzo del canale e riprendi.`;
    case 'rejected':
      return 'Il collegamento non è stato approvato: correggi l’indirizzo o gli avvisi e chiedi di nuovo l’approvazione, oppure scollegalo.';
    case 'revoked':
      return 'Scollegato: l’indirizzo è stato cancellato. Per ricollegare serve un nuovo collegamento.';
  }
}

export const REVOKE_CONFIRMATION = 'Scollegando, la piattaforma smette subito di inviare e cancella l’indirizzo del canale. Gli avvisi già inviati restano nel canale.';
export const WHY_IT_MATTERS =
  'Gli avvisi nella chat accorciano i tempi delle decisioni. Escono solo frasi fisse, senza nomi né contenuti, perché il canale è di un fornitore esterno e lo leggono molte persone.';
export const SECRET_NOTICE = 'L’indirizzo è segreto: dopo il salvataggio non si potrà più leggere, solo sostituire.';
