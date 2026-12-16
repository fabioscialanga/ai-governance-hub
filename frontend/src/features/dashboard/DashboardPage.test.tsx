import { describe, expect, it } from 'vitest';
import { screen, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '../../mocks/server';
import { renderApp } from '../../test/render';
import { fullMenu } from '../../test/menu';
import { U } from '../../mocks/data';

describe('Dashboard', () => {
  it('mostra decisioni, governance con numeratore/denominatore e stato delle componenti dal server', async () => {
    renderApp('/');
    // Contratto 0.7.0 (AC.12): la validazione dell'analisi delle cause di Supporto Clienti è ora una decisione del CAIO.
    expect(await screen.findByRole('heading', { level: 1, name: 'Tocca a te: 7 cose' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Decidi sul rischio' })).toHaveAttribute('href', '/attivita/40000000-0000-4000-8000-000000000001');

    const components = screen.getByRole('list', { name: "Componenti dell'indicatore" });
    expect(within(components).getByText(/11 su 17/)).toBeInTheDocument();
    // numeri grandi: percentuale in evidenza e conteggio sotto
    expect(within(components).getByText(/165 su 179, contati impiego per impiego/)).toBeInTheDocument();
    expect(within(components).getByText('solo informativa, non pesa sullo score')).toBeInTheDocument();
    // regole cambiate: niente confronto vuoto, spiegazione semplice
    expect(screen.getByText(/Nuovo modo di calcolo/)).toBeInTheDocument();
    expect(screen.getByText(/non è confrontabile: la serie riparte da qui/)).toBeInTheDocument();
    expect(screen.queryByText(/Regole di calcolo cambiate da/)).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Messa in uso · SmartHub Assist: Bloccato/ })).toBeInTheDocument();

    const proposal = screen.getByRole('region', { name: /Proposta dell’assistente/ });
    expect(within(proposal).getByText(/bozza/)).toBeInTheDocument();
    expect(within(proposal).getByText(/Fonti: matrice ruoli v2\.0/)).toBeInTheDocument();
  });

  it('la mappa si usa da tastiera: frecce per spostarsi, Invio per vedere il dettaglio', async () => {
    const { user } = renderApp('/');
    const group = await screen.findByRole('group', { name: /Mappa del portafoglio: 14 sistemi/ });
    const nodes = within(group).getAllByRole('button');
    expect(nodes).toHaveLength(14);
    expect(nodes.filter((n) => n.tabIndex === 0)).toHaveLength(1);
    const selected = nodes.find((n) => n.getAttribute('aria-pressed') === 'true')!;
    expect(selected).toHaveAccessibleName(/Analisi Documenti, rischio organizzativo alto, attende una tua decisione/);

    selected.focus();
    await user.keyboard('{ArrowRight}');
    const next = document.activeElement as HTMLElement;
    expect(next).not.toBe(selected);
    expect(nodes).toContain(next);
    await user.keyboard('{Enter}');
    expect(next).toHaveAttribute('aria-pressed', 'true');
    const name = next.getAttribute('aria-label')!.split(',')[0];
    expect(screen.getByRole('link', { name: new RegExp(`Apri (la scheda di|la decisione su) ${name}`) })).toBeInTheDocument();
  });

  it('con meno presidi attivi (organizzazione Beta) mostra meno voci e niente componenti dei presidi spenti', async () => {
    renderApp('/', U.anna);
    expect(await screen.findByRole('heading', { level: 1, name: /^Tocca a te: \d+ cos[ae]$/ })).toBeInTheDocument();
    // M20: si aprono tutti i gruppi di «Tutti i presidi» prima di controllare le voci
    const nav = await fullMenu();
    expect(within(nav).queryByRole('link', { name: 'Fornitori' })).not.toBeInTheDocument();
    expect(within(nav).queryByRole('link', { name: 'Incidenti' })).not.toBeInTheDocument();
    expect(within(nav).getByRole('link', { name: 'Presidi attivi' })).toBeInTheDocument();
    expect(screen.queryByText('ruoli critici qualificati')).not.toBeInTheDocument();
    expect(screen.getByText(/Primo calcolo/)).toBeInTheDocument();
  });

  it('mostra uno stato di errore con "Riprova" se il server fallisce', async () => {
    server.use(
      http.get('*/api/v1/dashboard', () =>
        HttpResponse.json({ error: { code: 'INTERNAL_ERROR', message: 'Errore interno.', details: {} } }, { status: 500 }),
      ),
    );
    renderApp('/');
    const alert = await screen.findByRole('alert');
    // il 500 non mostra il testo tecnico del server: dice che non è cambiato nulla e che cosa fare
    expect(alert).toHaveTextContent('non è cambiato nulla. Riprova tra poco');
    expect(alert).not.toHaveTextContent('Errore interno.');
    expect(within(alert).getByRole('button', { name: 'Riprova' })).toBeInTheDocument();
  });

  it('organizzazione senza impieghi: niente mappa né score vuoti, solo il primo progetto da raccontare', async () => {
    server.use(
      http.get('*/api/v1/dashboard', () =>
        HttpResponse.json({
          decisions: [],
          governance: { score: 50, previousScore: 50, changeReasons: [], perimeter: '', rulesVersion: 'score-1.0.0', components: [] },
          workflows: [],
          portfolio: [],
          proposals: [],
        }),
      ),
    );
    renderApp('/');
    expect(await screen.findByRole('heading', { level: 1, name: 'Benvenuto in AI Governance Hub' })).toBeInTheDocument();
    expect(await screen.findByText('Raccontaci il primo progetto con l’intelligenza artificiale')).toBeInTheDocument();
    expect(screen.getByText('Ancora nessun impiego dell’AI registrato.')).toBeInTheDocument();
    expect(screen.queryByText('Stato della governance')).not.toBeInTheDocument();
    expect(screen.queryByText('Percorsi in corso')).not.toBeInTheDocument();
  });

  it('una proposta non viene applicata senza motivazione esplicita', async () => {
    const { user } = renderApp('/');
    const proposal = await screen.findByRole('region', { name: /Proposta dell’assistente/ });
    await user.click(within(proposal).getByRole('button', { name: 'Scarta' }));
    const dialog = screen.getByRole('dialog', { name: /Scarta la proposta/ });
    await user.click(within(dialog).getByRole('button', { name: 'Scarta e registra' }));
    expect(within(dialog).getByRole('alert')).toHaveTextContent('La motivazione è obbligatoria.');
    await user.type(within(dialog).getByLabelText(/Motivazione/), 'corta');
    await user.click(within(dialog).getByRole('button', { name: 'Scarta e registra' }));
    expect(within(dialog).getByRole('alert')).toHaveTextContent(/almeno 10 caratteri/);
    await user.type(within(dialog).getByLabelText(/Motivazione/), ': revisori già separati da dicembre.');
    await user.click(within(dialog).getByRole('button', { name: 'Scarta e registra' }));
    expect(await screen.findByText('Proposta scartata e registrata.')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('Blocco 3: si apre con «Tocca a te: N cose», la prima azione e righe con che cosa, perché, entro quando e pulsante', async () => {
    renderApp('/');
    const head = await screen.findByRole('region', { name: 'Tocca a te: 7 cose' });
    expect(within(head).getByText(/^Per prima: /)).toBeInTheDocument();
    const rows = within(head).getByRole('list', { name: 'Poi' });
    const items = within(rows).getAllByRole('listitem');
    expect(items).toHaveLength(4);
    // ogni riga: un pulsante con il verbo, una scadenza in parole e (per le decisioni) il perché
    for (const li of items) {
      expect(within(li).getByRole('link', { name: /^[A-ZÀ-Ý][^:]+: / })).toBeInTheDocument();
      expect(li).toHaveTextContent(/(Entro|Scaduta|Senza scadenza|mancan)/i);
    }
    expect(head).toHaveTextContent(/Per prima: Analisi Documenti: decidi se accettare il rischio.*Perché: Se non decidi/);
    expect(within(head).getByRole('link', { name: 'Vedi tutte le 7 in «Le mie attività»' })).toHaveAttribute('href', '/attivita');
    // il resto è ripiegato
    const more = screen.getByText(/^Come sta l’organizzazione/).closest('details')!;
    expect(more).not.toHaveAttribute('open');
    expect(within(more).getByText('Stato della governance')).toBeInTheDocument();
  });

  it('Blocco 3: chi non ha decisioni ma ha attività legge comunque «Tocca a te» (non «nessuna decisione»)', async () => {
    renderApp('/', U.giulia);
    expect(await screen.findByRole('heading', { level: 1, name: /^Tocca a te: \d+ cose$/ })).toBeInTheDocument();
    expect(screen.queryByText(/Nessuna decisione ti attende/)).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Guarda i numeri e decidi' })).toBeInTheDocument();
  });

  it('Blocco 3: senza nulla da fare dice «Niente da fare per te oggi»', async () => {
    server.use(http.get('*/api/v1/tasks', () => HttpResponse.json({ data: [], total: 0, nextCursor: null })));
    renderApp('/', U.elena);
    expect(await screen.findByRole('heading', { level: 1, name: 'Niente da fare per te oggi' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Apri la prima/ })).not.toBeInTheDocument();
  });

  it('Blocco 3: gli indicatori in parole, senza sigle né versioni delle regole', async () => {
    renderApp('/');
    const brief = await screen.findByRole('region', { name: 'In breve' });
    expect(brief).toHaveTextContent(/14 impieghi dell’AI nel registro/);
    expect(brief).toHaveTextContent(/Stato della governance: 70 su 100/);
    expect(within(brief).getByText('Perché conta')).toBeInTheDocument();
    const top = [screen.getByRole('region', { name: /Tocca a te/ }), brief].map((el) => el.textContent ?? '').join(' ');
    for (const re of [/score-\d/, /\bI-[A-Z]{3}-\d/, /\b[A-Z]{2,5}-\d{4}-\d+/, /\bDP-\d{3}/, /\bevidenz[ae]\b/i, /\bowner\b/i, /\bart\. ?\d/i]) expect(top).not.toMatch(re);
    expect(screen.queryByText(/Regole di calcolo score-/)).not.toBeInTheDocument();
  });

  it('Blocco 3: sulla mappa un impiego con una tua decisione non è mai «in regola»', async () => {
    const { user } = renderApp('/', U.anna);
    await user.click(await screen.findByText(/^Come sta l’organizzazione/));
    const group = await screen.findByRole('group', { name: /Mappa del portafoglio/ });
    for (const node of within(group).getAllByRole('button')) {
      await user.click(node);
      const detail = node.closest('.map')!.querySelector('.map__detail')!;
      if (within(detail as HTMLElement).queryByRole('link', { name: /Apri la decisione/ })) expect(detail).not.toHaveTextContent(/in regola/);
    }
  });
});
