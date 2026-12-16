import { useSyncExternalStore } from 'react';

/**
 * UX-20: il titolo della pagina di dettaglio aperta (es. «Selezione CV»), per il terzo livello del percorso nella barra
 * in alto («Controllo › Sorveglianza umana › Selezione CV»). Lo registra l'intestazione della pagina; null altrove.
 */
let current: string | null = null;
const listeners = new Set<() => void>();

export function setPageTitle(v: string | null) {
  if (v === current) return;
  current = v;
  listeners.forEach((l) => l());
}

export function usePageTitle(): string | null {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => current,
  );
}
