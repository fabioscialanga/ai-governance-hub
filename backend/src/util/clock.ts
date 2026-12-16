/**
 * Orologio del server per i termini in ore (MVP 2). «Adesso» segue la data di riferimento (`referenceNow`): giorno di
 * riferimento, ora reale. Il seed della demo può fissare l'orologio per ricostruire una storia con le sue ore vere
 * (`withFixedClock`): mai usato dalle rotte.
 */
import { referenceNow } from './dates.js';

let fixed: Date | null = null;

export function now(): Date {
  return fixed ? new Date(fixed.getTime()) : referenceNow();
}

/** Istante fissato dal seed, se c'è (anche gli eventi di registro lo usano). */
export function fixedClock(): Date | null {
  return fixed ? new Date(fixed.getTime()) : null;
}

export async function withFixedClock<T>(at: Date, fn: () => Promise<T>): Promise<T> {
  const prev = fixed;
  fixed = at;
  try {
    return await fn();
  } finally {
    fixed = prev;
  }
}

export const HOUR = 3_600_000;
export const MINUTE = 60_000;

/** Somma giorni lavorativi (lunedì–venerdì, nessun calendario delle festività: limite noto). Negativi = indietro. */
export function addBusinessDays(from: Date, n: number): Date {
  const d = new Date(from.getTime());
  const step = n >= 0 ? 1 : -1;
  let left = Math.abs(n);
  while (left > 0) {
    d.setUTCDate(d.getUTCDate() + step);
    const wd = d.getUTCDay();
    if (wd !== 0 && wd !== 6) left--;
  }
  return d;
}

export function addDuration(from: Date, d: { hours?: number; days?: number; businessDays?: number }): Date {
  let t = new Date(from.getTime());
  if (d.days) t = new Date(t.getTime() + d.days * 24 * HOUR);
  if (d.hours) t = new Date(t.getTime() + d.hours * HOUR);
  if (d.businessDays) t = addBusinessDays(t, d.businessDays);
  return t;
}

/** Giorno di calendario (fuso di Roma) di un istante: è la `dueDate` mostrata accanto ai termini in ore. */
export function romeDay(d: Date): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
}

const hm = new Intl.DateTimeFormat('it-IT', { timeZone: 'Europe/Rome', hour: '2-digit', minute: '2-digit' });
const dm = new Intl.DateTimeFormat('it-IT', { timeZone: 'Europe/Rome', day: 'numeric', month: 'long' });
/** «le 11:30» oppure «le 09:00 del 27 novembre» (testi generati dal server). */
export function itTime(d: Date, ref: Date = now()): string {
  const sameDay = romeDay(d) === romeDay(ref);
  return sameDay ? `le ${hm.format(d)}` : `le ${hm.format(d)} del ${dm.format(d)}`;
}
export function itDayLong(d: Date | string): string {
  const x = typeof d === 'string' ? new Date(`${d}T12:00:00Z`) : d;
  return dm.format(x);
}

/** «1 h 40 min», «3 giorni»: durata leggibile. */
export function itDuration(ms: number): string {
  const min = Math.round(Math.abs(ms) / MINUTE);
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  if (h < 48) return min % 60 ? `${h} h ${min % 60} min` : `${h} h`;
  return `${Math.round(h / 24)} giorni`;
}
