/**
 * 0.10.0 (voce 14): nome breve dell'impiego, quello che si legge in elenchi, righe e titoli.
 * Il server lo manda (`shortName`); se manca vale la sua stessa regola: fino a 40 caratteri il nome; oltre, la parte
 * dopo l'ultimo « · » tagliata a 40 caratteri sull'ultima parola intera, con «…».
 */
export const SHORT_NAME_MAX = 40;

export function shortNameOf(name: string | null | undefined): string {
  const n = (name ?? '').trim().replace(/\s+/g, ' ');
  if (n.length <= SHORT_NAME_MAX) return n;
  const parts = n.split(' · ');
  const tail = (parts[parts.length - 1] || n).trim();
  if (tail.length <= SHORT_NAME_MAX) return tail;
  const cut = tail.slice(0, SHORT_NAME_MAX - 1);
  const sp = cut.lastIndexOf(' ');
  return `${(sp >= 20 ? cut.slice(0, sp) : cut).replace(/[\s,;:.·-]+$/, '')}…`;
}

/**
 * Il nome breve si legge male (va offerto «Dai un nome più chiaro» a chi può modificarlo): tagliato con «…»,
 * che comincia con la minuscola (una frase del Wizard, «estrae dall'audio il testo»), o un segnaposto («Sistema 003»).
 */
export function shortNameLooksPoor(short: string): boolean {
  const s = short.trim();
  return s.endsWith('…') || /^\p{Ll}/u.test(s) || /^(sistema|impiego|progetto|system|use|project)\s*\d+$/i.test(s) || s.length < 3;
}
