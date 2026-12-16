/**
 * Data di riferimento, come `REFERENCE_DATE` del backend: i dati finti sono costruiti attorno a un giorno preciso
 * (scadenze, mesi chiusi, sedute), quindi i test e la modalità dimostrativa senza backend non leggono il calendario vero.
 * Da quel giorno l'orologio scorre normalmente: attese, durate e conti alla rovescia restano veri.
 *
 * Usata da `src/test/clock.ts` (test) e da `main.tsx` (solo con `VITE_API_MOCK=true`). Mai con il backend vero.
 */
export const DEMO_REFERENCE_DATE = '2026-12-10';

/** `2026-12-10` (alle 10 di Roma) oppure una data e ora ISO; `null` se non è una data. */
export function referenceMs(raw: string): number | null {
  const iso = /^\d{4}-\d{2}-\d{2}$/.test(raw.trim()) ? `${raw.trim()}T10:00:00+01:00` : raw.trim();
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? null : ms;
}

/** Sposta `Date` (e `Date.now`) in modo che «adesso» sia la data di riferimento. Restituisce la data in uso. */
export function installReferenceClock(raw: string): string {
  const ms = referenceMs(raw);
  if (ms === null) throw new Error(`Data di riferimento non valida: ${raw}`);
  const RealDate = Date;
  const offset = ms - RealDate.now();
  class ReferenceDate extends RealDate {
    constructor(...args: unknown[]) {
      if (args.length === 0) super(RealDate.now() + offset);
      else super(...(args as [])); // stessi argomenti, a runtime
    }
    static now() {
      return RealDate.now() + offset;
    }
  }
  (globalThis as { Date: DateConstructor }).Date = ReferenceDate as unknown as DateConstructor;
  return new Date().toISOString();
}
