/**
 * Dopo un'azione in fondo a una pagina lunga l'esito si scrive in cima (titolo «Fatto…»): si torna su e il fuoco va
 * sul titolo, così chi ha appena finito vede che è andato tutto bene (anche sul telefono e con il lettore di schermo).
 */
export function revealPageTop(root: ParentNode = document) {
  window.requestAnimationFrame?.(() => {
    window.scrollTo?.({ top: 0 });
    const h = root.querySelector<HTMLElement>('main h1, h1');
    if (!h) return;
    if (!h.hasAttribute('tabindex')) h.setAttribute('tabindex', '-1');
    h.focus({ preventScroll: true });
  });
}

/** L'esito è scritto accanto ai pulsanti (che spesso spariscono a lavoro finito): lo si porta in vista e ci si mette il fuoco. */
export function revealElement(el: HTMLElement | null) {
  if (!el) return;
  window.requestAnimationFrame?.(() => {
    el.scrollIntoView?.({ block: 'center' });
    if (!el.hasAttribute('tabindex')) el.setAttribute('tabindex', '-1');
    el.focus({ preventScroll: true });
  });
}
