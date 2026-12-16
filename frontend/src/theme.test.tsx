import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, screen, waitFor, within } from '@testing-library/react';
import { U } from './mocks/data';
import { wizardDb } from './mocks/wizard';
import { renderApp } from './test/render';
import { defaultTheme, getTheme, initTheme, MOTION_KEY, setTheme, storedTheme, THEME_ICONS, THEME_KEY, type Theme } from './theme';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PRIMARY_BY_ROLE } from './routes';

const html = () => document.documentElement;
const nav = () => screen.getByRole('navigation', { name: 'Navigazione principale' });
const primaryLabels = () => within(within(nav()).getByRole('list', { name: 'Il tuo lavoro' })).getAllByRole('link').map((l) => l.querySelector('.nav-link__label')?.textContent);

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('M21 · scelta dell’aspetto', () => {
  it('predefinito: nei test il classico; VITE_THEME lo cambia per tutti, un valore sbagliato non conta', () => {
    expect(defaultTheme()).toBe('classico');
    vi.stubEnv('VITE_THEME', 'viola');
    expect(defaultTheme()).toBe('viola');
    vi.stubEnv('VITE_THEME', 'classico');
    expect(defaultTheme()).toBe('classico');
    vi.stubEnv('VITE_THEME', 'arancione');
    expect(defaultTheme()).toBe('classico');
  });

  it('la scelta vale subito su <html data-theme>, si ricorda nel browser e vince sul predefinito', () => {
    expect(html().dataset.theme).toBe('classico');
    act(() => setTheme('viola'));
    expect(getTheme()).toBe('viola');
    expect(html().dataset.theme).toBe('viola');
    expect(window.localStorage.getItem(THEME_KEY)).toBe('viola');
    // come a una nuova apertura della pagina: si riparte da ciò che è salvato
    vi.stubEnv('VITE_THEME', 'classico');
    expect(storedTheme()).toBe('viola');
    expect(initTheme()).toBe('viola');
    // un valore salvato non valido: si torna al predefinito
    window.localStorage.setItem(THEME_KEY, 'boh');
    expect(initTheme()).toBe('classico');
    expect(html().dataset.theme).toBe('classico');
  });

  it('dal menu «⋯»: «Nuovo» e «Classico» cambiano l’aspetto senza ricaricare; «Ferma le animazioni» si ricorda', async () => {
    const { user } = renderApp('/', U.franco);
    await within(nav()).findByRole('link', { name: 'Impieghi AI' });
    await user.click(screen.getByLabelText('Altro: accedi, parole usate'));
    const group = screen.getByRole('group', { name: 'Aspetto' });
    expect(within(group).getByRole('button', { name: 'Classico' })).toHaveAttribute('aria-pressed', 'true');
    await user.click(within(group).getByRole('button', { name: 'Nuovo' }));
    expect(html().dataset.theme).toBe('viola');
    expect(window.localStorage.getItem(THEME_KEY)).toBe('viola');
    // il guscio cambia impianto: barra in alto con il percorso, «Tutti i presidi» come pulsante
    expect(await screen.findByRole('navigation', { name: 'Dove sei' })).toHaveTextContent('Per te');
    expect(within(nav()).getByRole('button', { name: /Tutti i presidi/ })).toHaveAttribute('aria-expanded', 'false');
    // e si torna indietro dal menu «⋯» del nuovo aspetto
    await user.click(screen.getByLabelText('Altro: aspetto, animazioni, parole usate'));
    await user.click(screen.getByRole('button', { name: 'Ferma le animazioni' }));
    expect(html().dataset.motion).toBe('off');
    expect(window.localStorage.getItem(MOTION_KEY)).toBe('off');
    // il menu resta aperto dopo «Ferma le animazioni»: si sceglie subito «Classico»
    if (!screen.queryByRole('group', { name: 'Aspetto' })) await user.click(screen.getByLabelText('Altro: aspetto, animazioni, parole usate'));
    await user.click(within(screen.getByRole('group', { name: 'Aspetto' })).getByRole('button', { name: 'Classico' }));
    expect(html().dataset.theme).toBe('classico');
    expect(window.localStorage.getItem(THEME_KEY)).toBe('classico');
    expect(nav().querySelector('details.nav-all')).not.toBeNull();
    expect(screen.queryByRole('navigation', { name: 'Dove sei' })).not.toBeInTheDocument();
  });
});

describe.each<Theme>(['classico', 'viola'])('M21 · aspetto «%s»: le pagine principali si montano senza errori', (theme) => {
  const use = () => act(() => setTheme(theme));

  it('guscio e Dashboard: la prima azione resta una sola, la stessa («Per prima»)', async () => {
    use();
    renderApp('/', U.franco);
    await within(nav()).findByRole('link', { name: 'Impieghi AI' });
    if (theme === 'viola') {
      expect(await screen.findByRole('heading', { level: 1, name: 'Buongiorno, Franco' })).toBeInTheDocument();
      const box = screen.getByRole('region', { name: /Per prima/ });
      const go = within(box).getByRole('link'); // un solo pulsante, con un verbo preciso
      expect(within(box).getAllByRole('link')).toHaveLength(1);
      expect(go.getAttribute('href')).toMatch(/^\/attivita\//);
      // UX-03: con una priorità, le altre attività stanno sotto «Altre attività» (la priorità non si ripete)
      expect(await screen.findByRole('heading', { name: 'Altre attività' })).toBeInTheDocument();
      expect(screen.getByRole('heading', { name: 'Mappa dei rischi' })).toBeInTheDocument();
    } else {
      expect(await screen.findByRole('heading', { level: 1, name: /^Tocca a te/ })).toBeInTheDocument();
      expect((await screen.findAllByRole('link', { name: /^Decidi/ })).length).toBeGreaterThanOrEqual(1);
    }
    expect(screen.queryByRole('heading', { name: /Qualcosa è andato storto/ })).not.toBeInTheDocument();
  });

  it('Dashboard di chi non governa il portafoglio: al posto della mappa «In attesa di altri» (nel nuovo aspetto, UX-03)', async () => {
    use();
    renderApp('/', U.paolo);
    await within(nav()).findByRole('link', { name: 'Incidenti' });
    if (theme === 'viola') {
      expect(await screen.findByRole('heading', { level: 1, name: 'Buongiorno, Paolo' })).toBeInTheDocument();
      expect(await screen.findByRole('heading', { name: 'In attesa di altri' })).toBeInTheDocument();
      expect(screen.queryByRole('heading', { name: 'Mappa dei rischi' })).not.toBeInTheDocument();
    } else {
      expect(await screen.findByRole('heading', { level: 1 })).toBeInTheDocument();
    }
  });

  it('Wizard: racconto e domande; nel nuovo aspetto quattro passi e il consiglio di Leo e Sofi', async () => {
    use();
    const home = renderApp('/wizard', U.sara);
    expect(await screen.findByRole('heading', { level: 1, name: /Racconta il progetto/ })).toBeInTheDocument();
    if (theme === 'viola') {
      const steps = screen.getByRole('list', { name: 'Passi del Wizard' });
      expect(within(steps).getAllByRole('listitem').map((li) => li.textContent?.replace(/^\d/, '').replace(/^(Fatto|Adesso|Dopo): /, ''))).toEqual(['Racconto', 'Domande', 'Proposta', 'Invio']);
      expect(within(steps).getByText('Racconto').closest('li')).toHaveAttribute('aria-current', 'step');
    }
    // la sessione lasciata a metà si propone una volta sola
    await waitFor(() => expect(screen.getAllByRole('link', { name: /^Riprendi/ }).length).toBeGreaterThan(0));
    expect(screen.getAllByRole('link', { name: /^Riprendi/ })).toHaveLength(theme === 'viola' ? 1 : 2);
    home.unmount();
    const id = [...wizardDb.sessions.values()].find((s) => s.authorId === U.sara)!.id;
    renderApp(`/wizard/${id}`, U.sara);
    expect(await screen.findByRole('button', { name: /Avanti/ })).toBeInTheDocument();
    if (theme === 'viola') {
      const steps = screen.getByRole('list', { name: 'Passi del Wizard' });
      expect(within(steps).getByText('Domande').closest('li')).toHaveAttribute('aria-current', 'step');
      expect(screen.getByRole('heading', { name: 'Leo e Sofi' })).toBeInTheDocument();
      expect(screen.getByText(/Se hai dubbi scegli «Non so»/)).toBeInTheDocument();
    } else {
      expect(screen.queryByRole('list', { name: 'Passi del Wizard' })).not.toBeInTheDocument();
    }
  });

  it('ingresso: la scelta dei percorsi dimostrativi e la pagina di accesso', async () => {
    use();
    window.localStorage.setItem('agh.demoWelcome', 'show');
    const a = renderApp('/', U.franco);
    const h = await screen.findByRole('heading', { level: 1, name: 'Che cosa vuoi vedere?' });
    expect(within(h.closest('section')!).getAllByRole('button').filter((b) => b.className.includes('demo-welcome__choice'))).toHaveLength(3);
    expect(h.closest('section')!.classList.contains('demo-welcome--v')).toBe(theme === 'viola');
    // nuovo aspetto: pagina intera, il guscio (menu e barra in alto) resta sotto, inerte, finché non si sceglie
    expect(document.querySelector('.shell')!.hasAttribute('inert')).toBe(theme === 'viola');
    a.unmount();
    window.localStorage.setItem('agh.demoWelcome', 'seen');
    renderApp('/accedi');
    expect(await screen.findByRole('heading', { level: 1 })).toBeInTheDocument();
    expect(document.querySelector('.auth-v__claim') !== null).toBe(theme === 'viola');
  });

  it('M20 · regole del menu: al massimo cinque voci in vista, le stesse nei due aspetti; il resto in «Tutti i presidi»', async () => {
    use();
    for (const [u, expected] of [
      [U.franco, ['Dashboard', 'Le mie attività', 'Impieghi AI', 'Incidenti', 'Relazione al vertice']],
      [U.roberto, ['Dashboard', 'Relazione al vertice', 'Impieghi AI', 'Rischio e conformità', 'Le mie attività']],
    ] as const) {
      const a = renderApp('/', u);
      await within(nav()).findByRole('link', { name: 'Impieghi AI' });
      await waitFor(() => expect(primaryLabels()).toEqual(expected));
      expect(primaryLabels().length).toBeLessThanOrEqual(5);
      a.unmount();
    }
    expect(Object.values(PRIMARY_BY_ROLE).every((p) => p.length <= 5)).toBe(true);
  });
});

describe('M21 · nuovo aspetto: «Tutti i presidi» a schede', () => {
  it('apre una vista a schede con i gruppi del ruolo (ogni scheda col suo titolo, nessuna voce doppia, nessuna delle cinque in vista); si chiude cambiando pagina', async () => {
    act(() => setTheme('viola'));
    const { user } = renderApp('/', U.franco);
    await within(nav()).findByRole('link', { name: 'Impieghi AI' });
    const btn = within(nav()).getByRole('button', { name: /Tutti i presidi/ });
    await user.click(btn);
    expect(btn).toHaveAttribute('aria-expanded', 'true');
    const view = await screen.findByRole('heading', { level: 1, name: 'Tutti i presidi' });
    const section = view.closest('section')!;
    const links = within(section).getAllByRole('link');
    const hrefs = links.map((l) => l.getAttribute('href'));
    expect(new Set(hrefs).size).toBe(hrefs.length);
    for (const p of PRIMARY_BY_ROLE.caio) expect(hrefs).not.toContain(p);
    const cards = [...section.querySelectorAll('.all-presidi__card')];
    expect(cards.length).toBeLessThan(8);
    for (const c of cards) {
      const n = c.querySelectorAll('a').length;
      expect(n).toBeLessThanOrEqual(5);
      // ogni scheda ha il titolo del suo gruppo, anche con una voce sola
      expect(!!c.querySelector('.all-presidi__title')).toBe(true);
    }
    await user.click(within(section).getByRole('link', { name: 'Controlli e prove' }));
    expect(await screen.findByRole('navigation', { name: 'Dove sei' })).toHaveTextContent('Impieghi e rischio');
    expect(screen.queryByRole('heading', { level: 1, name: 'Tutti i presidi' })).not.toBeInTheDocument();
    // la pagina aperta resta in vista nel menu, segnata per il lettore di schermo
    expect(within(nav()).getByRole('link', { name: 'Controlli e prove' })).toHaveAttribute('aria-current', 'page');
  });
});

describe('M21 · icona della scheda', () => {
  const svg = () => document.head.querySelector('link[rel="icon"][type="image/svg+xml"]')?.getAttribute('href');
  const ico = () => document.head.querySelector('link[rel="icon"]:not([type])')?.getAttribute('href') ?? null;
  const color = () => document.head.querySelector('meta[name="theme-color"]')?.getAttribute('content');

  it('l’icona e il colore della barra seguono l’aspetto scelto', () => {
    act(() => setTheme('classico'));
    expect(svg()).toBe('/favicon-classico.svg');
    expect(ico()).toBeNull();
    expect(color()).toBe('#0A7A6E');
    act(() => setTheme('viola'));
    expect(svg()).toBe('/favicon.svg');
    expect(ico()).toBe('/favicon.ico');
    expect(document.head.querySelector('link[rel="apple-touch-icon"]')?.getAttribute('href')).toBe('/apple-touch-icon.png');
    expect(color()).toBe('#6229CF');
    act(() => setTheme('classico'));
    expect(svg()).toBe('/favicon-classico.svg');
    expect(document.head.querySelector('link[rel="apple-touch-icon"]')).toBeNull();
  });

  it('i file delle icone esistono; il predefinito della pagina (index.html) è l’icona nuova, viola', () => {
    const root = process.cwd();
    for (const t of Object.values(THEME_ICONS)) for (const f of [t.svg, t.ico, t.apple]) if (f) for (const dir of ['public', 'public-mock']) expect(existsSync(join(root, dir, f)), `${dir}${f}`).toBe(true);
    expect(readFileSync(join(root, 'public/favicon.svg'), 'utf8')).toContain('#6229CF');
    const html = readFileSync(join(root, 'index.html'), 'utf8');
    expect(html).toContain('href="/favicon.svg"');
    expect(html).toContain('content="#6229CF"');
  });
});
