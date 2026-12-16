import { describe, expect, it } from 'vitest';
import { screen, within } from '@testing-library/react';
import { U } from '../../mocks/data';
import { renderApp } from '../../test/render';
import { expectPlain, visibleText } from '../../test/plainWords';

describe('Ingresso dimostrativo (solo con i dati inventati)', () => {
  it('alla prima apertura propone tre percorsi; «Prova il Wizard» entra come responsabile e apre il Wizard', async () => {
    window.localStorage.setItem('agh.demoWelcome', 'show');
    const { user } = renderApp('/', U.franco);
    const h = await screen.findByRole('heading', { level: 1, name: 'Che cosa vuoi vedere?' });
    const list = within(h.closest('section')!).getAllByRole('button').filter((b) => b.className.includes('demo-welcome__choice'));
    expect(list.map((b) => b.querySelector('.demo-welcome__title')?.textContent)).toEqual([
      'Ho un’idea di progetto: prova il Wizard',
      'La giornata di chi governa l’AI',
      'Un esame di Compliance',
    ]);
    expectPlain(visibleText(screen.getByRole('main')));
    await user.click(list[0]);
    expect(await screen.findByRole('heading', { level: 1, name: /Racconta il progetto/ })).toBeInTheDocument();
    expect(window.localStorage.getItem('agh.demoUser')).toBe(U.sara);
    expect(window.localStorage.getItem('agh.demoWelcome')).toBe('seen');
  });

  it('senza i dati inventati (o dopo la scelta) si entra nella Dashboard come sempre', async () => {
    renderApp('/', U.franco);
    expect(await screen.findByRole('heading', { level: 1, name: /^Tocca a te/ })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Che cosa vuoi vedere?' })).not.toBeInTheDocument();
  });
});
