import { afterEach, describe, expect, it } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderApp } from '../test/render';
import { __setLangForTests, LANG_KEY, pageReload, tc } from '../i18n';
import { EN } from '../i18n/en';
import { LanguageSwitch, ServerTextNote } from './LanguageSwitch';

function spyReload() {
  const calls = { n: 0 };
  const orig = pageReload.run;
  pageReload.run = () => {
    calls.n += 1;
  };
  return { calls, restore: () => (pageReload.run = orig) };
}

describe('selettore della lingua', () => {
  afterEach(() => __setLangForTests('it'));

  it('sta nel fondo del menu: IT è scelto, EN salva la scelta nel browser e ricarica la pagina', async () => {
    const { user } = renderApp('/');
    await screen.findByLabelText('Utente demo'); // il fondo del menu è pronto (utenti demo caricati)
    const group = await screen.findByRole('group', { name: 'Lingua' });
    const it = within(group).getByRole('button', { name: 'Italiano' });
    const en = within(group).getByRole('button', { name: 'English' });
    expect(it).toHaveAttribute('aria-pressed', 'true');
    expect(en).toHaveAttribute('aria-pressed', 'false');
    expect(en).toHaveAttribute('lang', 'en');
    const reload = spyReload();
    try {
      await user.click(en);
      expect(window.localStorage.getItem(LANG_KEY)).toBe('en');
      expect(reload.calls.n).toBe(1);
    } finally {
      reload.restore();
    }
  });

  it('c’è anche nella pagina di accesso', async () => {
    renderApp('/accedi');
    const group = await screen.findByRole('group', { name: 'Lingua' });
    expect(within(group).getByRole('button', { name: 'English' })).toBeInTheDocument();
  });

  it('la lingua ricordata decide quale pulsante è scelto (in inglese il gruppo si chiama «Language»)', () => {
    __setLangForTests('en', EN);
    render(<LanguageSwitch />);
    const group = screen.getByRole('group', { name: 'Language' });
    expect(within(group).getByRole('button', { name: 'English' })).toHaveAttribute('aria-pressed', 'true');
    expect(document.documentElement.lang).toBe('en');
  });

  it('un testo con contesto prende la traduzione del suo contesto, senza cambiare l’italiano', () => {
    expect(tc('fornitore', 'Apri la verifica')).toBe('Apri la verifica');
    __setLangForTests('en', EN);
    expect(tc('fornitore', 'Apri la verifica')).toBe('Open the assessment');
    expect(tc('revisione', 'Apri la verifica')).toBe('Open the review');
  });
});

describe('nota sui testi del server ancora in italiano', () => {
  afterEach(() => __setLangForTests('it'));

  it('in italiano non c’è', () => {
    const { container } = render(<ServerTextNote />);
    expect(container).toBeEmptyDOMElement();
  });

  it('in inglese compare una volta sola e, chiusa, non torna', async () => {
    __setLangForTests('en', EN);
    const user = userEvent.setup();
    const first = render(<ServerTextNote />);
    expect(screen.getByText(/still in Italian/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Got it' }));
    expect(screen.queryByText(/still in Italian/)).not.toBeInTheDocument();
    first.unmount();
    render(<ServerTextNote />);
    expect(screen.queryByText(/still in Italian/)).not.toBeInTheDocument();
  });
});
