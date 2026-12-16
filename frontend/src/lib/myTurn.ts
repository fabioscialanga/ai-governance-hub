/**
 * «Tocca a te» si decide QUI, per tutte le funzioni: lista, dettaglio, Dashboard e intestazioni usano questa regola.
 * Vale il giudizio del server (`myTurn`, calcolato per chi guarda) e, quando c'è, la sua azione principale; in sola
 * lettura (presidio spento, pratica chiusa) non tocca mai a nessuno. Così la lista non dice «tocca a te» mentre il
 * dettaglio dice «tu non devi fare niente».
 */
export function isMyTurn(x: { myTurn?: boolean | null; readOnly?: boolean | null } | null | undefined): boolean {
  return !!x && x.myTurn === true && !x.readOnly;
}
