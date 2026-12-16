import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '../../mocks/server';
import { SYS, U } from '../../mocks/data';
import { renderApp } from '../../test/render';
import { fullMenu } from '../../test/menu';

/** Il FormData di jsdom non passa dal fetch di Node: nei test si serializza il multipart a mano (come in SystemPage.test). */
function sendMultipartAsText() {
  const realFetch = globalThis.fetch;
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    if (!(init?.body instanceof FormData)) return realFetch(input, init);
    const boundary = '----agh-test-boundary';
    let body = '';
    for (const [name, value] of init.body.entries()) {
      body += `--${boundary}\r\nContent-Disposition: form-data; name="${name}"`;
      body += typeof value === 'string' ? `\r\n\r\n${value}\r\n` : `; filename="${value.name}"\r\nContent-Type: ${value.type || 'application/octet-stream'}\r\n\r\n${await value.text()}\r\n`;
    }
    body += `--${boundary}--\r\n`;
    const headers = new Headers(init.headers);
    headers.set('Content-Type', `multipart/form-data; boundary=${boundary}`);
    return realFetch(input, { ...init, body, headers });
  });
}
afterEach(() => vi.restoreAllMocks());

const nav = () => screen.getByRole('navigation', { name: 'Navigazione principale' });
const main = () => screen.getByRole('main');

describe('Menu: le tre sezioni non sono più «In arrivo»', () => {
  it('CAIO: Rischio, Controlli e Documentazione stanno in «Impieghi e rischio» (M20); niente voci «in arrivo» nel menu', async () => {
    const { user } = renderApp('/');
    await user.click(await within(nav()).findByRole('button', { name: 'Impieghi e rischio' }));
    const gov = within(nav()).getByRole('list', { name: 'Impieghi e rischio' });
    for (const name of ['Rischio e conformità', 'Controlli e prove', 'Documentazione']) {
      expect(await within(gov).findByRole('link', { name })).toBeInTheDocument();
    }
    // le funzioni senza schermata non stanno nel menu (M18): hanno solo la loro pagina «In arrivo»
    expect(within(nav()).queryByRole('button', { name: /In arrivo/ })).not.toBeInTheDocument();
    expect(within(await fullMenu()).queryByRole('link', { name: 'Impronta ambientale' })).not.toBeInTheDocument();
  });

  it('board: vede Rischio e conformità ma non il dettaglio di controlli e documenti', async () => {
    renderApp('/', U.roberto);
    expect(await within(nav()).findByRole('link', { name: 'Rischio e conformità' })).toBeInTheDocument();
    const n = await fullMenu();
    expect(within(n).queryByRole('link', { name: 'Controlli e prove' })).not.toBeInTheDocument();
    expect(within(n).queryByRole('link', { name: 'Documentazione' })).not.toBeInTheDocument();
  });
});

describe('Rischio e conformità', () => {
  it('CAIO: gruppi per livello AI Act, scoperti più gravi con prossimo passo, fonte e data, avviso legale', async () => {
    renderApp('/rischio', U.franco);
    expect(await screen.findByRole('heading', { level: 1, name: 'Rischio e conformità' })).toBeInTheDocument();
    const gaps = await screen.findByRole('heading', { name: 'Che cosa manca, dal più grave' });
    const gapList = within(gaps.closest('section')!).getByRole('list');
    // la DPIA scaduta di Analisi Documenti è tra gli scoperti, con il prossimo passo
    expect(within(gapList).getAllByText(/Prossimo passo:/).length).toBeGreaterThan(0);
    expect(gapList).toHaveTextContent('Analisi Documenti');
    const overview = screen.getByRole('heading', { name: 'Impieghi per livello di rischio AI Act' }).closest('section')!;
    expect(within(overview).getByRole('button', { name: /Alto rischio\s*2/ })).toBeInTheDocument();
    expect(within(overview).getByRole('button', { name: /Obblighi di trasparenza\s*2/ })).toBeInTheDocument();
    expect(within(overview).getByRole('button', { name: /Rischio minimo\s*10/ })).toBeInTheDocument();
    expect(screen.getByText(/Fonte: gli obblighi calcolati dal server/)).toHaveTextContent(/Dati letti il/);
    expect(screen.getByText(/I riferimenti normativi/)).toHaveTextContent('da verificare con un legale');
    // un solo pulsante principale
    expect(main().querySelectorAll('.btn--primary')).toHaveLength(1);
  });

  it('i conteggi per impiego vengono dalle catene: SmartHub Assist ha 13 soddisfatti, 3 in corso, 1 scoperto, 1 da chiarire', async () => {
    renderApp('/rischio?livello=transparency', U.franco);
    const section = (await screen.findByRole('heading', { name: 'Impiego per impiego' }, { timeout: 4000 })).closest('section')!;
    const link = within(section).getByRole('link', { name: /SmartHub Assist/ });
    const card = link.closest('li')!;
    expect(card).toHaveTextContent('13 soddisfatti');
    expect(card).toHaveTextContent('3 in corso');
    expect(card).toHaveTextContent('1 scoperti');
    expect(card).toHaveTextContent('1 da chiarire');
  });

  it('filtro per livello: solo gli impieghi ad alto rischio', async () => {
    const { user } = renderApp('/rischio', U.franco);
    await screen.findByRole('heading', { name: 'Impiego per impiego' });
    await user.selectOptions(screen.getByLabelText('Livello AI Act'), 'high_risk');
    const section = screen.getByRole('heading', { name: 'Impiego per impiego' }).closest('section')!;
    expect(within(section).getByRole('link', { name: /Selezione CV/ })).toBeInTheDocument();
    expect(within(section).queryByRole('link', { name: /SmartHub Assist/ })).not.toBeInTheDocument();
  });

  it('responsabile (Giulia): vede solo i propri impieghi', async () => {
    renderApp('/rischio', U.giulia);
    expect(await screen.findByText(/impieghi di cui sei responsabile/)).toBeInTheDocument();
    const section = screen.getByRole('heading', { name: 'Impiego per impiego' }).closest('section')!;
    expect(within(section).getByRole('link', { name: /Selezione CV/ })).toBeInTheDocument();
    expect(within(section).queryByRole('link', { name: /SmartHub Assist/ })).not.toBeInTheDocument();
    expect(within(section).queryByRole('link', { name: /Analisi Documenti/ })).not.toBeInTheDocument();
    // il filtro per responsabile non serve
    expect(screen.queryByLabelText('Responsabile')).not.toBeInTheDocument();
  });

  it('board (Roberto): solo il quadro sintetico, senza dettaglio per impiego né catene lette', async () => {
    const chains: string[] = [];
    server.events.on('request:start', ({ request }) => {
      if (request.url.includes('/compliance-chain')) chains.push(request.url);
    });
    renderApp('/rischio', U.roberto);
    expect(await screen.findByRole('heading', { name: 'Il quadro d’insieme' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Che cosa manca, dal più grave' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /SmartHub Assist/ })).not.toBeInTheDocument();
    expect(screen.getByText(/il riepilogo degli obblighi di ogni impiego nel registro/)).toBeInTheDocument();
    expect(chains).toEqual([]);
    server.events.removeAllListeners();
  });

  it('Beta: vede solo i propri impieghi, nessun dato di Alfa', async () => {
    renderApp('/rischio', U.anna);
    const section = (await screen.findByRole('heading', { name: 'Impiego per impiego' }, { timeout: 4000 })).closest('section')!;
    expect(within(section).getByRole('link', { name: /Priorità dei reclami clienti/ })).toBeInTheDocument();
    expect(main()).not.toHaveTextContent('SmartHub Assist');
    expect(main()).not.toHaveTextContent('Selezione CV');
    // l'impiego senza categoria sta tra i «da classificare»
    expect(within(main()).getByRole('button', { name: /Da classificare\s*1/ })).toBeInTheDocument();
  });

  it('stato vuoto: registro senza impieghi spiega che cosa succederà', async () => {
    server.use(http.get('*/api/v1/systems', () => HttpResponse.json([])));
    renderApp('/rischio', U.franco);
    expect(await screen.findByText('Il registro non ha ancora impieghi.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Vai agli impieghi' })).toBeInTheDocument();
  });

  it('una catena non leggibile non blocca la vista: lo dice e usa il riepilogo del registro', async () => {
    server.use(http.get(`*/api/v1/systems/${SYS.smarthub}/compliance-chain`, () => HttpResponse.json({ error: { code: 'INTERNAL', message: 'errore', details: {} } }, { status: 500 })));
    renderApp('/rischio', U.franco);
    expect((await screen.findByText(/Dati incompleti:/, {}, { timeout: 4000 })).closest('.notice')).toHaveTextContent('SmartHub Assist');
    expect(screen.getByRole('heading', { name: 'Impiego per impiego' })).toBeInTheDocument();
  });
});

describe('Controlli e prove', () => {
  it('Compliance (Laura): catene ferme, decisioni in attesa e chi deve fare cosa', async () => {
    renderApp('/controlli', U.laura);
    expect(await screen.findByRole('heading', { level: 1, name: 'Controlli e prove' })).toBeInTheDocument();
    expect(await screen.findByRole('heading', { name: /Controlli senza prova/ })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /Prove scadute o respinte \(1\)/ })).toBeInTheDocument();
    const awaiting = screen.getByRole('heading', { name: /In attesa di decisione/ }).closest('section')!;
    expect(within(awaiting).getAllByText(/Requisito/).length).toBeGreaterThan(0);
    expect(screen.getByRole('heading', { name: 'Chi deve fare cosa' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Laura Conti \(tu\)/ })).toBeInTheDocument();
  });

  it('filtro per persona: solo le cose di quella persona', async () => {
    const { user } = renderApp('/controlli', U.franco);
    const btn = await screen.findByRole('button', { name: /^Giulia Moretti/ });
    await user.click(btn);
    expect(btn).toHaveAttribute('aria-pressed', 'true');
    const rows = main().querySelectorAll('.risk-ev');
    expect(rows.length).toBeGreaterThan(0);
    rows.forEach((r) => expect(r).toHaveTextContent(/Giulia Moretti/));
  });

  it('board: il dettaglio non c’è, rimanda al quadro d’insieme', async () => {
    renderApp('/controlli', U.roberto);
    expect(await screen.findByText('Per il vertice c’è il quadro d’insieme.')).toBeInTheDocument();
    expect(within(main()).getByRole('link', { name: 'Rischio e conformità' })).toBeInTheDocument();
  });

  it('auditor: legge tutto, nessun pulsante per agire', async () => {
    renderApp('/controlli', U.elena);
    expect(await screen.findByRole('heading', { name: /In attesa di decisione/ })).toBeInTheDocument();
    expect(main().querySelectorAll('.btn--primary')).toHaveLength(0);
  });
});

describe('Documentazione', () => {
  it('CAIO: elenco di ciò che manca per impiego, con chi lo produce e il file scaricabile', async () => {
    renderApp('/documentazione', U.franco);
    expect(await screen.findByRole('heading', { level: 1, name: 'Documentazione' })).toBeInTheDocument();
    const art = await screen.findByRole('article', { name: 'Documenti di Analisi Documenti' }, { timeout: 4000 });
    expect(art).toHaveTextContent('Valutazione d’impatto privacy (DPIA)');
    expect(art).toHaveTextContent('da aggiornare');
    expect(art).toHaveTextContent(/Lo aggiorna Marco Rinaldi/);
    expect(within(art).getByRole('button', { name: /Scarica/ })).toBeInTheDocument();
    // i documenti in regola non compaiono finché non si chiedono
    expect(screen.queryByRole('article', { name: 'Documenti di Sistema 001' })).not.toBeInTheDocument();
    // altri documenti nei presidi che li gestiscono
    expect(screen.getByRole('heading', { name: 'Altri documenti, nei presidi che li gestiscono' })).toBeInTheDocument();
  });

  it('dalla scheda di un impiego: tutti i suoi documenti richiesti', async () => {
    renderApp(`/documentazione?impiego=${SYS.analisi}&stato=tutti`, U.franco);
    const art = await screen.findByRole('article', { name: 'Documenti di Analisi Documenti' }, { timeout: 4000 });
    expect(within(art).getAllByText('C’è').length).toBeGreaterThan(0);
    expect(screen.getAllByRole('article')).toHaveLength(1);
  });

  it('responsabile (Giulia): solo i documenti dei suoi impieghi', async () => {
    renderApp('/documentazione?stato=tutti', U.giulia);
    await screen.findByRole('article', { name: 'Documenti di Selezione CV' }, { timeout: 4000 });
    expect(screen.queryByRole('article', { name: 'Documenti di Analisi Documenti' })).not.toBeInTheDocument();
  });

  it('board: non vede la documentazione di dettaglio', async () => {
    renderApp('/documentazione', U.roberto);
    expect(await screen.findByText('Per il vertice c’è il quadro d’insieme.')).toBeInTheDocument();
  });
});

describe('Collegamenti', () => {
  it('la dashboard porta a Rischio e conformità', async () => {
    renderApp('/', U.franco);
    await waitFor(() => expect(screen.getByRole('link', { name: /Rischio e conformità/, current: false })).toBeInTheDocument());
    expect(within(main()).getByRole('link', { name: /Dove siamo esposti/ })).toHaveAttribute('href', '/rischio');
  });
});

describe('Documentazione: ogni riga che chiede qualcosa dice che cosa fare e ci porta con un clic', () => {
  const MARTA = U.marta;
  const findRow = async (article: HTMLElement, name: RegExp) => {
    const rows = within(article).getAllByRole('listitem').filter((li) => li.classList.contains('risk-doc'));
    const row = rows.find((li) => name.test(li.querySelector('.risk-doc__name')?.textContent ?? ''));
    if (!row) throw new Error(`riga ${name} non trovata`);
    return row;
  };

  it('Compliance di Beta (Marta): la riga che le tocca ha «Carica il documento», i passi in cima e le sue righe per prime', async () => {
    renderApp('/documentazione', MARTA);
    const art = await screen.findByRole('article', { name: 'Documenti di Priorità dei reclami clienti' }, { timeout: 4000 });
    expect(screen.getByRole('heading', { name: 'Come si fa' })).toBeInTheDocument();
    const rows = within(art).getAllByRole('listitem').filter((li) => li.classList.contains('risk-doc'));
    // la prima riga è la sua
    expect(rows[0]).toHaveTextContent('Da caricare da te');
    expect(within(rows[0]).getByRole('button', { name: /^Carica il documento/ })).toBeInTheDocument();
    // un solo pulsante principale nella pagina
    expect(main().querySelectorAll('.btn--primary')).toHaveLength(1);
  });

  it('quando tocca a un altro dice chi e che cosa può fare chi guarda', async () => {
    renderApp('/documentazione', MARTA);
    const art = await screen.findByRole('article', { name: 'Documenti di Priorità dei reclami clienti' }, { timeout: 4000 });
    const other = within(art).getAllByRole('listitem').find((li) => li.classList.contains('risk-doc') && /Lo produce Luca Bianchi/.test(li.textContent ?? ''))!;
    expect(other).toHaveTextContent('Tu non devi fare nulla');
    expect(other).toHaveTextContent(/scrivi direttamente a Luca Bianchi/);
    expect(within(other).getByRole('button', { name: /Caricalo al posto suo/ })).toBeInTheDocument();
  });

  it('«Che cos’è e che cosa deve contenere» si apre sulla riga: a che cosa serve, contenuti, formato, chi approva', async () => {
    const { user } = renderApp(`/documentazione?impiego=${SYS.analisi}`, U.franco);
    const art = await screen.findByRole('article', { name: 'Documenti di Analisi Documenti' }, { timeout: 4000 });
    const row = await findRow(art, /DPIA/);
    const summary = within(row).getByText('Che cos’è e che cosa deve contenere');
    await user.click(summary);
    const box = summary.closest('details')!;
    expect(box).toHaveAttribute('open');
    expect(box).toHaveTextContent('Valuta i rischi per i dati personali');
    expect(box).toHaveTextContent('Deve contenere almeno:');
    expect(box).toHaveTextContent('PDF, DOCX, XLSX, PNG, JPEG, TXT o CSV, al massimo 25 MB');
    expect(box).toHaveTextContent('Chi lo approva: Una persona di Compliance (o il CAIO)');
    expect(box).toHaveTextContent('GDPR art. 35 — da verificare con un legale');
  });

  it('dopo il caricamento dalla riga, la riga dice che cosa succede: in attesa di approvazione da …', async () => {
    sendMultipartAsText();
    const { user } = renderApp('/documentazione?stato=tutti', MARTA);
    const art = await screen.findByRole('article', { name: 'Documenti di Priorità dei reclami clienti' }, { timeout: 4000 });
    const row = (await findRow(art, /classificazione/i));
    await user.click(within(row).getByRole('button', { name: /^Carica il documento/ }));
    const dialog = screen.getByRole('dialog', { name: 'Carica un documento' });
    await user.type(within(dialog).getByLabelText(/Titolo/), 'Nota di classificazione reclami');
    await user.upload(within(dialog).getByLabelText(/^File/), new File(['nota'], 'nota.txt', { type: 'text/plain' }));
    await user.click(within(dialog).getByRole('button', { name: 'Carica il documento' }));
    await user.click(within(await screen.findByRole('dialog', { name: 'Documento caricato' })).getByRole('button', { name: 'Chiudi' }));
    expect(await screen.findByText(/«Nota di classificazione reclami» caricato per Priorità dei reclami clienti/)).toBeInTheDocument();
    await waitFor(async () => {
      const fresh = await findRow(screen.getByRole('article', { name: 'Documenti di Priorità dei reclami clienti' }), /classificazione/i);
      expect(fresh).toHaveTextContent('Da approvare');
      expect(fresh).toHaveTextContent('In attesa di approvazione da Anna Ricci');
    });
  });

  it('nessun gergo interno: niente riferimenti ai documenti di progetto, niente «!» isolati', async () => {
    for (const path of ['/documentazione?stato=tutti', '/rischio', '/controlli']) {
      const { unmount } = renderApp(path, U.franco);
      await screen.findByRole('heading', { level: 1 });
      await waitFor(() => expect(main().querySelector('[role=status] .skeleton')).toBeNull(), { timeout: 6000 });
      const text = main().textContent ?? '';
      expect(text).not.toMatch(/Specifica §|EVT-/);
      expect(text).not.toMatch(/(^|\s)!\s/);
      unmount();
    }
  });
});

describe('Rischio e Controlli: azione sulla riga', () => {
  it('Rischio: chi è incaricato di un documento lo carica dalla riga dello scoperto', async () => {
    renderApp('/rischio', U.rinaldi);
    // Marco Rinaldi segue la DPIA scaduta di Analisi Documenti
    const gaps = (await screen.findByRole('heading', { name: 'Che cosa manca, dal più grave' }, { timeout: 4000 })).closest('section')!;
    expect(within(gaps).getByRole('button', { name: /Carica la nuova versione/ })).toBeInTheDocument();
  });

  it('Rischio: per un obbligo da chiarire porta alle domande sull’impiego, già aperte', async () => {
    renderApp('/rischio', U.franco);
    const gaps = (await screen.findByRole('heading', { name: 'Che cosa manca, dal più grave' }, { timeout: 4000 })).closest('section')!;
    const link = within(gaps).getAllByRole('link', { name: /Rispondi alle domande/ })[0];
    expect(link.getAttribute('href')).toMatch(/\/sistemi\/.+\?rispondi=1$/);
  });

  it('Controlli: Giulia vede in «Da fare per te» il documento che le è affidato su un impiego di altri, con il caricamento a un clic', async () => {
    renderApp('/controlli', U.giulia);
    const todo = (await screen.findByRole('heading', { name: 'Da fare per te' }, { timeout: 4000 })).closest('section')!;
    expect(within(todo).getByRole('button', { name: /SmartHub Assist: Carica il documento/ })).toBeInTheDocument();
  });
});
