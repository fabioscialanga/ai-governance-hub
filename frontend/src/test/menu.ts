import { fireEvent, screen, waitFor, within } from '@testing-library/react';

/** Il menu principale. */
export const mainNav = () => screen.getByRole('navigation', { name: 'Navigazione principale' });

/**
 * M20: i gruppi di «Tutti i presidi» sono chiusi finché non li si apre. Per controllare che una voce ci sia (o non ci
 * sia) si aprono tutti i gruppi presenti adesso e si restituisce il menu.
 */
export function expandMenu() {
  const nav = mainNav();
  for (const b of within(nav).queryAllByRole('button', { expanded: false })) fireEvent.click(b);
  return nav;
}

/** Attende una voce del menu, aprendo i gruppi man mano che compaiono (le voci dei presidi arrivano col server). */
export function findMenuLink(name: string | RegExp) {
  return waitFor(() => within(expandMenu()).getByRole('link', { name }));
}

/**
 * Attende che il menu sia completo (compare una voce legata a un presidio, di solito «Impieghi AI»), apre tutti i
 * gruppi e restituisce il menu: da qui si può controllare anche che una voce NON ci sia.
 */
export async function fullMenu(anchor: string | RegExp = 'Impieghi AI') {
  await findMenuLink(anchor);
  return expandMenu();
}

type Clicker = { click: (el: Element) => Promise<void> };

/** M20: «Il mio accesso», «Parole usate», «Esci» e «Accedi con il tuo account» stanno nel menu personale in fondo alla barra. */
export async function openFootMenu(user: Clicker) {
  const summary = await waitFor(() => {
    const s = document.querySelector<HTMLElement>('.sidebar__foot .foot-menu summary');
    if (!s) throw new Error('menu personale non ancora presente');
    return s;
  });
  if (!summary.parentElement!.hasAttribute('open')) await user.click(summary);
  return summary.parentElement as HTMLElement;
}

/** Esce dalla sessione vera passando dal menu personale. */
export async function signOutFromMenu(user: Clicker) {
  await openFootMenu(user);
  await user.click(await screen.findByRole('button', { name: 'Esci' }));
}
