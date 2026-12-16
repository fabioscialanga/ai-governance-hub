import { longDate } from '../../lib/format';
import type { AuditChain, JobFailure } from '../../api/platform';

import { getLang, t, tp } from '../../i18n';
/** «il 9 dicembre alle 00:00» (ora locale). */
export function when(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const day = longDate(iso).replace(/ \d{4}$/, '');
  if (getLang() === 'en') return `on ${day} at ${hh}:${mm}`;
  return `${/^(8|11) /.test(day) ? 'l’' : 'il '}${day} alle ${hh}:${mm}`; // i18n-ok
}

/** Che cosa non è stato elaborato, in parole (il server dà `jobText` dalla 0.9.9). */
const ENTITY: Record<string, string> = {
  task: t('attività'),
  incident: t('incidente'),
  action: t('azione'),
  vendor: t('fornitore'),
  vendor_dispute: t('contestazione'),
  contract: t('contratto'),
  decision_point: t('punto di controllo umano'),
  audit_engagement: t('verifica'),
  audit_finding: t('rilievo'),
  wizard_session: t('sessione del Wizard'),
  system: t('impiego'),
  evidence: t('prova'),
};
export const entityWord = (kind: string) => ENTITY[kind] ?? t('oggetto');
const FEMININE = new Set([t('attività'), t('azione'), t('contestazione'), t('verifica'), t('sessione del Wizard'), t('prova')]);
/** «un incidente», «un’attività», «una verifica». */
export function withArticle(kind: string): string {
  const w = entityWord(kind);
  if (getLang() === 'en') return `${/^[aeiou]/i.test(w) ? 'an' : 'a'} ${w}`;
  if (!FEMININE.has(w)) return `un ${w}`; // i18n-ok
  return /^[aeiouàèéìòù]/i.test(w) ? `un’${w}` : `una ${w}`; // i18n-ok
}

export function failureText(f: JobFailure): string {
  const text = f.jobText ?? t('lavoro del giro automatico');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** Dove aprire l'oggetto, se ha una pagina. */
export function failureHref(f: JobFailure): string | null {
  const id = encodeURIComponent(f.entityId);
  switch (f.entityType) {
    case 'task':
      return `/attivita/${id}`;
    case 'incident':
      return `/incidenti/${id}`;
    case 'action':
      return `/azioni/${id}`;
    case 'vendor':
      return `/fornitori/${id}`;
    case 'vendor_dispute':
      return `/fornitori/apri/contestazione/${id}`;
    case 'contract':
      return `/fornitori/apri/contratto/${id}`;
    case 'decision_point':
      return `/sorveglianza/punti/${id}`;
    case 'audit_engagement':
      return `/verifiche/incarichi/${id}`;
    case 'audit_finding':
      return `/verifiche/rilievi/${id}`;
    case 'system':
      return `/sistemi/${id}`;
    default:
      return null;
  }
}

/** Frase di testa per la Dashboard e la pagina: quante, che cosa, da quanto. */
export function failuresHeadline(open: number, persistent: number, first: JobFailure | undefined): string {
  const what = first ? `: ${first.jobText ?? t('lavoro del giro automatico')}${open > 1 ? t(' e altro') : ''}` : '';
  const n = tp('Una scadenza non è stata elaborata dal giro automatico|{count} scadenze non sono state elaborate dal giro automatico', open);
  const many = persistent ? ` (${tp('una da più giri|{count} da più giri', persistent)})` : '';
  return `${n}${what}${many}.`;
}

export const FAILURE_WHAT_TO_DO =
  t('Gli altri oggetti sono stati elaborati normalmente. Spesso si sistema da sola al giro successivo (ogni 5 minuti); se resta per più giri c’è un dato da correggere: avvisa chi amministra la piattaforma, indicando l’oggetto qui sotto.');

const TABLE: Record<string, string> = { audit_events: t('Storia delle decisioni e dei fatti'), security_events: t('Eventi di sicurezza (accessi)') };
export const tableWord = (table: string) => TABLE[table] ?? table;

export type ChainState = { kind: 'ok'; checkedAt: string | null } | { kind: 'broken'; table: string; seq: number | null; detail: string | null } | { kind: 'unchecked' };

export function chainState(c: AuditChain): ChainState {
  const broken = c.chains.find((x) => x.lastCheck && !x.lastCheck.ok);
  if (broken) return { kind: 'broken', table: broken.table, seq: broken.lastCheck?.brokenAtSeq ?? null, detail: broken.lastCheck?.detail ?? null };
  const checks = c.chains.map((x) => x.lastCheck).filter((x): x is NonNullable<typeof x> => !!x);
  if (!checks.length) return { kind: 'unchecked' };
  // l'ultimo controllo comune: il più vecchio tra le tabelle
  const at = checks.map((x) => x.checkedAt ?? '').sort()[0] || null;
  return { kind: 'ok', checkedAt: at };
}

export function chainHeadline(s: ChainState): string {
  if (s.kind === 'ok') return t('Il registro è integro: ultimo controllo {when}.', { when: when(s.checkedAt) || t('registrato') });
  if (s.kind === 'broken')
    return s.seq !== null
      ? t('Il registro risulta alterato dalla riga {seq} ({table}).', { seq: s.seq, table: tableWord(s.table).toLowerCase() })
      : t('Il registro risulta alterato ({table}).', { table: tableWord(s.table).toLowerCase() });
  return t('Il registro non è ancora stato controllato: il primo controllo avviene nel giro di notte.');
}

export const CHAIN_BROKEN_TODO =
  t('Non cancellare e non correggere nulla: serve com’è per capire che cosa è successo. Avvisa subito chi amministra la piattaforma e la sicurezza, confronta l’ultima impronta conservata fuori con quella di oggi e annota da quando le righe non tornano. Le righe precedenti a quella indicata restano affidabili.');
