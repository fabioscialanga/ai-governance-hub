import { ApiError, errorMessage } from '../../api/client';
import type { BoardAction, BoardNextStep } from '../../api/board';
import type { NextTone } from '../../components/NextStepBox';
import { locale, t } from '../../i18n';

/** Dove porta l'azione principale; null = si fa nella pagina in cui si è. */
export function boardHref(a: BoardAction | null): string | null {
  if (!a) return null;
  switch (a.kind) {
    case 'open_report':
    case 'open_review':
    case 'decide':
    case 'approve':
      return a.reportId ? `/board/report/${a.reportId}` : null;
    case 'open_action':
      return a.actionId ? `/azioni/${a.actionId}` : null;
    default:
      return null;
  }
}

export function toneOf(ns: BoardNextStep): NextTone {
  if (ns.primaryAction) return 'you';
  if (/^(Approvato|Nessuna decisione aperta|Tutte le richieste|Approved|No open decisions|All requests)/.test(ns.heading)) return 'calm';
  return 'waiting';
}

const UNMET_TEXT: Record<string, string> = {
  requests: t('aggiungi almeno una decisione richiesta, completa'),
  natures: t('indica per ogni commento se è un fatto, una stima, una dichiarazione di terzi o un’opinione'),
  cutoff: t('fissa la data di chiusura dei dati'),
  all_requests_outcome: t('ogni richiesta deve avere un esito (decisa o rinviata con motivo)'),
};

/** Errori del server in parole semplici, con il motivo vero quando c'è. */
export function boardError(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.code === 'GATE_NOT_SATISFIED' && Array.isArray(err.details.unmet)) {
      const parts = (err.details.unmet as { key?: string; label?: string; detail?: string | null }[]).map((u) => (u.detail ? `${UNMET_TEXT[u.key ?? ''] ?? u.label} (${u.detail})` : UNMET_TEXT[u.key ?? ''] ?? u.label ?? ''));
      return t('Non ancora: {parts}.', { parts: parts.join('; ') });
    }
    if (err.code === 'REPORT_LOCKED') return t('La relazione è già stata inviata: la versione inviata non cambia più. La pagina è stata aggiornata.');
    if (err.code === 'REPORT_STATE_CHANGED') return t('La relazione è cambiata nel frattempo: la pagina è stata aggiornata.');
    if (err.code === 'DEFERRAL_LIMIT_REACHED') return t('È il terzo rinvio: la richiesta va riesaminata e riformulata, non rinviata ancora.');
    if (err.code === 'MODULE_INACTIVE') return t('Il presidio Relazione al vertice non è attivo per la tua organizzazione.');
    if (['SEGREGATION_OF_DUTIES', 'FORBIDDEN', 'VALIDATION_ERROR', 'REPORT_EXISTS', 'REQUEST_EXISTS', 'REQUEST_DECIDED', 'NO_REVIEWER', 'NO_APPROVER'].includes(err.code)) return err.message;
  }
  return errorMessage(err);
}

export const todayIso = () => new Date().toISOString().slice(0, 10);
export function plusDays(d: string, n: number) {
  return new Date(Date.parse(`${d.slice(0, 10)}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
}

/** «1 ottobre – 31 dicembre 2026» */
export function periodText(from: string, to: string) {
  const f = (d: string, y: boolean) => new Intl.DateTimeFormat(locale(), { day: 'numeric', month: 'long', ...(y ? { year: 'numeric' } : {}), timeZone: 'UTC' }).format(new Date(`${d}T12:00:00Z`));
  if (!from || !to) return '';
  return `${f(from, from.slice(0, 4) !== to.slice(0, 4))} – ${f(to, true)}`;
}

/** Proposta di periodo per una seduta: il trimestre che la contiene (inizio del trimestre → fine del trimestre). */
export function quarterOf(meeting: string) {
  const y = Number(meeting.slice(0, 4));
  const q = Math.floor((Number(meeting.slice(5, 7)) - 1) / 3);
  const from = `${y}-${String(q * 3 + 1).padStart(2, '0')}-01`;
  const end = new Date(Date.UTC(y, q * 3 + 3, 0)).toISOString().slice(0, 10);
  return { from, to: end };
}
