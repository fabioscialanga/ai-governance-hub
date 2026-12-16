/**
 * 0.10.1 (T-211): nelle voci del registro (anche `history[]` dei dettagli) `summary` è il testo salvato, identico;
 * la frase da mostrare è `presentation`, composta dal server. Il frontend non ripulisce nessuno dei due.
 */
export function historyText(h: { summary?: string | null; presentation?: string | null }): string {
  return h.presentation || h.summary || '';
}
