import { useEffect, useState } from 'react';
import { pad2 } from './format';
import { locale, t, tp } from '../i18n';

function toDate(iso: string | null | undefined): Date | null {
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d;
}

/**
 * Ora corrente che si aggiorna da sola: serve ai conti alla rovescia e ai confronti con le date del server.
 * Si aggiorna con un intervallo leggero (di default ogni minuto), quando si torna sulla scheda o sulla finestra e,
 * se si passa `refreshKey` (per esempio `dataUpdatedAt` della query), ogni volta che arrivano dati nuovi: così una
 * pagina rimasta aperta non confronta i dati appena arrivati con l'ora del montaggio.
 */
export function useNow(everyMs = 60_000, refreshKey?: unknown): Date {
  const [state, setState] = useState(() => ({ now: new Date(), key: refreshKey }));
  // Dati nuovi: l'ora si rinfresca già in questo render, senza un render intermedio con l'ora vecchia.
  let now = state.now;
  if (!Object.is(state.key, refreshKey)) {
    now = new Date();
    setState({ now, key: refreshKey });
  }
  useEffect(() => {
    const tick = () => setState((s) => ({ ...s, now: new Date() }));
    const onVisible = () => {
      if (document.visibilityState === 'visible') tick();
    };
    const timer = window.setInterval(tick, everyMs);
    window.addEventListener('focus', tick);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', tick);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [everyMs]);
  return now;
}

function sameDay(a: Date, b: Date) {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

/** "14:30" */
export function clock(iso: string | null | undefined): string {
  const d = toDate(iso);
  return d ? `${pad2(d.getHours())}:${pad2(d.getMinutes())}` : '';
}

/**
 * Istante in parole: "le 11:30", "le 09:00 di domani", "le 09:00 del 27 novembre".
 * Si usa dopo "entro" o "alle".
 */
export function whenText(iso: string | null | undefined, now = new Date()): string {
  const d = toDate(iso);
  if (!d) return '';
  const time = clock(iso);
  if (sameDay(d, now)) return t('le {time}', { time });
  const tomorrow = new Date(now);
  tomorrow.setDate(now.getDate() + 1);
  if (sameDay(d, tomorrow)) return t('le {time} di domani', { time });
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (sameDay(d, yesterday)) return t('le {time} di ieri', { time });
  const day = new Intl.DateTimeFormat(locale(), { day: 'numeric', month: 'long', ...(d.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}) }).format(d);
  return t('le {time} del {day}', { time, day });
}

/** Durata leggibile: "40 minuti", "1 h 40 min", "5 ore", "3 giorni". */
export function durationText(minutes: number): string {
  const m = Math.max(0, Math.round(minutes));
  if (m < 60) return tp('{count} minuto|{count} minuti', m);
  if (m < 120) {
    const rest = m - 60;
    return rest ? t('1 h {rest} min', { rest }) : t('1 ora');
  }
  const h = Math.floor(m / 60);
  if (h < 48) return t('{count} ore', { count: h });
  // come il server (util/clock.ts itDuration): i giorni si arrotondano, così elenco e dettaglio dicono lo stesso ritardo
  const days = Math.round(h / 24);
  return t('{count} giorni', { count: days });
}

export interface Countdown {
  /** "mancano 5 ore" / "scaduto da 2 ore" */
  text: string;
  /** solo la durata: "5 ore", "2 ore" */
  left: string;
  /** "entro le 11:30 (mancano 5 ore)" */
  full: string;
  overdue: boolean;
  /** meno di 24 ore (o già scaduto): va messo in evidenza */
  urgent: boolean;
  minutes: number;
}

/** Conto alla rovescia leggibile verso una scadenza (istante ISO). */
export function countdown(dueIso: string | null | undefined, now = new Date()): Countdown | null {
  const d = toDate(dueIso);
  if (!d) return null;
  const minutes = Math.round((d.getTime() - now.getTime()) / 60_000);
  const overdue = minutes < 0;
  const left = durationText(Math.abs(minutes));
  // al singolare solo «1 minuto», «1 ora» e «1 h 20 min»
  const single = Math.abs(minutes) === 1 || (Math.abs(minutes) >= 60 && Math.abs(minutes) < 120);
  const text = overdue ? t('scaduto da {left}', { left }) : single ? t('manca {left}', { left }) : t('mancano {left}', { left });
  return {
    text,
    left,
    full: t('entro {when} ({text})', { when: whenText(dueIso, now), text }),
    overdue,
    urgent: overdue || minutes < 24 * 60,
    minutes,
  };
}

/** Per le date senza ora (scadenze delle azioni): "mancano 3 giorni", "scade oggi", "scaduta da 2 giorni". */
export function dayCountdown(dateIso: string | null | undefined, now = new Date()): { text: string; overdue: boolean; urgent: boolean } | null {
  const d = toDate(dateIso);
  if (!d) return null;
  const a = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  const b = Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
  const days = Math.round((b - a) / 86_400_000);
  if (days === 0) return { text: t('scade oggi'), overdue: false, urgent: true };
  if (days === 1) return { text: t('scade domani'), overdue: false, urgent: true };
  if (days > 1) return { text: t('mancano {count} giorni', { count: days }), overdue: false, urgent: days <= 3 };
  return { text: days === -1 ? t('scaduta da 1 giorno') : t('scaduta da {count} giorni', { count: -days }), overdue: true, urgent: true };
}
