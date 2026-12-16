import { describe, expect, it } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '../mocks/server';
import { U } from '../mocks/data';
import { renderApp } from '../test/render';
import { fullMenu, openFootMenu } from '../test/menu';
import { MAX_GROUP_ITEMS, MAX_GROUPS, NAV_GROUPS, PRIMARY_BY_ROLE, splitNav, WIZARD_ITEM } from '../routes';
import { NAV_ICON_NAMES } from './Shell';

describe('Shell', () => {
  it('menu per lavori: al massimo cinque voci in vista per ruolo, il resto in «Tutti i presidi»; niente voci «in arrivo»', async () => {
    const nav = () => screen.getByRole('navigation', { name: 'Navigazione principale' });
    for (const [u, expected] of [
      [U.franco, ['Dashboard', 'Le mie attività', 'Impieghi AI', 'Incidenti', 'Relazione al vertice']],
      [U.roberto, ['Dashboard', 'Relazione al vertice', 'Impieghi AI', 'Rischio e conformità', 'Le mie attività']],
    ] as const) {
      const a = renderApp('/', u);
      await within(nav()).findByRole('link', { name: 'Impieghi AI' });
      await waitFor(() => expect(within(within(nav()).getByRole('list', { name: 'Il tuo lavoro' })).getAllByRole('link').map((l) => l.querySelector('.nav-link__label')?.textContent)).toEqual(expected));
      const all = nav().querySelector('details.nav-all')!;
      expect(all).not.toHaveAttribute('open');
      expect(all.querySelector('summary')).toHaveTextContent('Tutti i presidi');
      expect(within(await fullMenu()).queryByRole('link', { name: 'Impronta ambientale' })).not.toBeInTheDocument();
      a.unmount();
    }
    // il vertice: niente strumenti né qualificazioni
    renderApp('/', U.roberto);
    const n = await fullMenu();
    expect(within(n).queryByRole('link', { name: 'Strumenti autorizzati' })).not.toBeInTheDocument();
    expect(within(n).queryByRole('link', { name: 'Le mie qualificazioni' })).not.toBeInTheDocument();
  });

  it('M20 · definizione: gruppi brevi (al massimo cinque voci, meno di otto gruppi), un’icona diversa per ogni voce e ogni gruppo', () => {
    const groups = NAV_GROUPS.filter((g) => g.items.length > 0);
    expect(groups.length).toBeLessThanOrEqual(MAX_GROUPS + 1); // + «Per te», che resta sempre vuoto (le sue voci sono in vista)
    for (const g of groups) {
      expect(g.items.length, g.label).toBeLessThanOrEqual(MAX_GROUP_ITEMS);
      // titolo di una o due parole (più la congiunzione)
      expect(g.label.split(' ').filter((w) => !['e', 'di', 'del'].includes(w)).length, g.label).toBeLessThanOrEqual(2);
    }
    const items = groups.flatMap((g) => g.items);
    // una voce compare una volta sola
    expect(new Set(items.map((i) => i.to)).size).toBe(items.length);
    // icone: una per voce e una per gruppo, tutte diverse e tutte disegnate
    const icons = [...items.map((i) => i.icon), ...groups.filter((g) => g.label !== 'Per te').map((g) => g.icon), WIZARD_ITEM.icon];
    expect(icons.every((i) => !!i && NAV_ICON_NAMES.includes(i)), icons.join(',')).toBe(true);
    expect(new Set(icons).size, icons.join(',')).toBe(icons.length);
    // etichette brevi: una riga anche a 390 px
    for (const i of items) expect(i.label.length, i.label).toBeLessThanOrEqual(24);
    // «Per te» finisce sempre in vista per ogni ruolo: il gruppo non compare mai
    for (const role of Object.keys(PRIMARY_BY_ROLE)) {
      const { primary, rest } = splitNav(NAV_GROUPS, role);
      expect(primary.length).toBeLessThanOrEqual(5);
      expect(rest.find((g) => g.label === 'Per te'), role).toBeUndefined();
    }
  });

  it('M20 · per ogni ruolo: meno di otto gruppi, al massimo cinque voci per gruppo, nessuna voce doppia, gruppo di una voce senza titolo, nessuna icona ripetuta', async () => {
    for (const u of [U.franco, U.laura, U.rinaldi, U.paolo, U.chiara, U.elena, U.davide, U.roberto, U.anna]) {
      const a = renderApp('/', u);
      const nav = await fullMenu();
      const rows = [...nav.querySelectorAll('.nav-groups > li')];
      expect(rows.length, u).toBeLessThan(8);
      for (const row of rows) {
        const toggle = row.querySelector('button.nav-group__toggle');
        if (!toggle) {
          // gruppo con una voce sola: niente titolo ripiegabile, la voce sta da sola
          expect(row.querySelectorAll('a').length, u).toBe(1);
          continue;
        }
        const list = within(nav).getByRole('list', { name: toggle.textContent!.trim() });
        const n = within(list).getAllByRole('link').length;
        expect(n, `${u} ${toggle.textContent}`).toBeGreaterThanOrEqual(2);
        expect(n, `${u} ${toggle.textContent}`).toBeLessThanOrEqual(5);
        expect(toggle).toHaveAttribute('aria-controls', list.id);
        // dentro un gruppo le voci non hanno icone: nessun doppione possibile con quella del titolo
        expect(list.querySelectorAll('svg.nav-icon').length).toBe(0);
      }
      const hrefs = within(nav).getAllByRole('link').map((l) => l.getAttribute('href'));
      expect(new Set(hrefs).size, `${u}: ${hrefs.join(' ')}`).toBe(hrefs.length);
      // icone visibili nel menu (senza le frecce): tutte diverse
      const drawn = [...nav.querySelectorAll('svg.nav-icon path')].map((p) => p.getAttribute('d')).filter((d) => d !== 'M9 6l6 6-6 6');
      expect(new Set(drawn).size, u).toBe(drawn.length);
      a.unmount();
    }
  });

  it('M20 · i gruppi sono chiusi, si apre da solo quello della pagina aperta; aperto/chiuso si ricorda nella sessione', async () => {
    const first = renderApp('/controlli', U.franco);
    const nav = () => screen.getByRole('navigation', { name: 'Navigazione principale' });
    const here = await within(nav()).findByRole('button', { name: 'Impieghi e rischio' });
    expect(here).toHaveAttribute('aria-expanded', 'true');
    expect(nav().querySelector('details.nav-all')).toHaveAttribute('open');
    // la voce della pagina aperta è segnata anche per il lettore di schermo
    expect(within(nav()).getByRole('link', { name: 'Controlli e prove' })).toHaveAttribute('aria-current', 'page');
    const ctl = within(nav()).getByRole('button', { name: 'Controllo' });
    expect(ctl).toHaveAttribute('aria-expanded', 'false');
    expect(within(nav()).queryByRole('link', { name: 'Sorveglianza umana' })).not.toBeInTheDocument();
    await first.user.click(ctl);
    expect(ctl).toHaveAttribute('aria-expanded', 'true');
    expect(within(nav()).getByRole('link', { name: 'Sorveglianza umana' })).toBeInTheDocument();
    first.unmount();
    // stessa sessione, altra pagina: «Controllo» resta aperto
    renderApp('/', U.franco);
    expect(await within(nav()).findByRole('button', { name: 'Controllo' })).toHaveAttribute('aria-expanded', 'true');
    expect(within(nav()).getByRole('button', { name: 'Registri' })).toHaveAttribute('aria-expanded', 'false');
  });

  it('M20 · fondo del menu in due righe: «Segnala» problema e uso affiancati con il nome completo; «Parole usate» nel menu «Altro»', async () => {
    const { user } = renderApp('/', U.franco);
    const group = await screen.findByRole('group', { name: 'Segnala' });
    expect(within(group).getByRole('button', { name: 'Segnala un problema' })).toHaveTextContent('Problema');
    expect(within(group).getByRole('link', { name: 'Segnala un uso' })).toHaveAttribute('href', '/shadow-ai/segnala');
    // le voci del menu personale compaiono solo aprendolo
    expect(screen.queryByRole('link', { name: 'Parole usate: che cosa vuol dire' })).not.toBeInTheDocument();
    await openFootMenu(user);
    await user.click(screen.getByRole('link', { name: 'Parole usate: che cosa vuol dire' }));
    expect(await screen.findByRole('heading', { level: 1, name: /Parole/ })).toBeInTheDocument();
    // cambiando pagina il menu personale si richiude
    expect(screen.queryByRole('link', { name: 'Parole usate: che cosa vuol dire' })).not.toBeInTheDocument();
  });

  it('la pagina «in arrivo» resta raggiungibile dal suo indirizzo', async () => {
    // M19: «Cultura e adesione» ha la sua schermata; resta «in arrivo» l'Impronta ambientale
    renderApp('/impronta');
    expect(await screen.findByRole('heading', { level: 1, name: 'Impronta ambientale' })).toBeInTheDocument();
    expect(screen.getByText(/In arrivo\./)).toBeInTheDocument();
  });

  it("il selettore dell'utente demo imposta l'header X-Demo-User", async () => {
    const seen: (string | null)[] = [];
    server.events.on('request:start', ({ request }) => {
      if (request.url.endsWith('/api/v1/me')) seen.push(request.headers.get('X-Demo-User'));
    });
    const { user } = renderApp('/');
    const select = await screen.findByLabelText('Utente demo');
    await waitFor(() => expect(seen).toContain((select as HTMLSelectElement).value));
    await user.selectOptions(select, U.laura);
    await waitFor(() => expect(seen).toContain(U.laura));
    expect(await screen.findByText(/vista Compliance/)).toBeInTheDocument();
    server.events.removeAllListeners();
  });

  it('segnala se gli utenti demo non sono disponibili', async () => {
    server.use(http.get('*/api/v1/demo-users', () => HttpResponse.error()));
    renderApp('/');
    expect(await screen.findByText(/Utenti demo non disponibili/)).toBeInTheDocument();
    // il contenuto non resta uno scheletro: dice che cosa è successo e che cosa fare
    expect(await screen.findByRole('heading', { name: 'Non riesco a sapere chi sei' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Ricarica la pagina' })).toBeInTheDocument();
  });
});
