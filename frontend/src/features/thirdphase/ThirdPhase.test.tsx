import { describe, expect, it } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import { renderApp } from '../../test/render';
import { expectPlain, visibleText } from '../../test/plainWords';
import { U } from '../../mocks/data';
import { cmpDb } from '../../mocks/comparison';
import { colDb } from '../../mocks/integrations';
import { culDb } from '../../mocks/culture';

const main = () => screen.getByRole('main');
const header = () => main().querySelector('header.sh') as HTMLElement;
const dialog = () => screen.getByRole('dialog');

describe('Confronto (conf-0.1.0)', () => {
  it('CAIO: frase di confine in cima, cinque indicatori come frasi, una pagina da leggere', async () => {
    renderApp('/confronto', U.franco);
    expect(await screen.findByRole('heading', { level: 1, name: 'Confronto' })).toBeInTheDocument();
    const list = await within(main()).findByRole('list', { name: 'Indicatori' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(5);
    expect(header()).toHaveTextContent('nessun dato esce dall’organizzazione');
    expect(header()).toHaveTextContent('Niente da fare: è una pagina da leggere');
    expect(list).toHaveTextContent('67%, era 76% tre mesi fa; il vostro obiettivo interno è 85%.');
    expect(list).toHaveTextContent('È stato proposto di abbassarlo a 80%: decide Roberto Lombardi.');
    expect(list).toHaveTextContent('aprile–giugno 2026: non confrontabile, le regole di calcolo erano diverse');
    expect(list.textContent).not.toMatch(/score-|Q[1-4]\b/);
    expectPlain(visibleText(main()));
  });

  it('gruppi: si chiedono scegliendo un criterio; i gruppi piccoli confluiscono in «Altri», i valori sotto soglia non si mostrano', async () => {
    const a = renderApp('/confronto', U.franco);
    await within(main()).findByRole('list', { name: 'Indicatori' });
    await a.user.click(within(main()).getByRole('button', { name: 'Livello di rischio' }));
    const table = await within(main()).findByRole('table', { name: 'Valori per Livello di rischio' });
    expect(table).toHaveTextContent('Rischio medio');
    expect(table).toHaveTextContent('Altri (Rischio alto, Senza livello)');
    expect(within(table).getAllByText('non mostrato').length).toBeGreaterThan(0);
    expect(main()).toHaveTextContent('Troppo pochi impieghi in questo gruppo per mostrare il valore senza riconoscere le persone.');
    await a.user.click(within(table).getByRole('button', { name: 'Rischio medio' }));
    expect(await within(table).findByRole('link', { name: 'SmartHub Assist' })).toHaveAttribute('href', expect.stringContaining('/sistemi/'));
    expect(table.textContent).not.toMatch(/responsabile/i);
  });

  it('vertice: tocca a lui decidere l’abbassamento; chi lo ha proposto non c’entra', async () => {
    const a = renderApp('/confronto', U.roberto);
    await within(main()).findByRole('list', { name: 'Indicatori' });
    expect(header()).toHaveTextContent('Tocca a te: decidi sul nuovo riferimento');
    await a.user.click(within(header()).getByRole('button', { name: 'Decidi' }));
    expect(dialog()).toHaveTextContent('oggi 85%, proposto 80%');
    await a.user.click(within(dialog()).getByLabelText('Mantieni quello attuale'));
    await a.user.type(within(dialog()).getByLabelText('Perché'), 'Il piano resta quello approvato a inizio anno.');
    await a.user.click(within(dialog()).getByRole('button', { name: 'Mantieni quello attuale' }));
    await waitFor(() => expect(cmpDb.refs.find((r) => r.value === 80)?.status).toBe('rejected'));
    await waitFor(() => expect(header()).toHaveTextContent('Niente da fare'));
  });

  it('abbassare un riferimento: la finestra lo dice prima dell’invio e poi chi decide', async () => {
    cmpDb.refs = cmpDb.refs.filter((r) => r.status !== 'awaiting_decision');
    const a = renderApp('/confronto', U.franco);
    const list = await within(main()).findByRole('list', { name: 'Indicatori' });
    await a.user.click(within(list).getByRole('button', { name: 'Cambia il riferimento: Requisiti coperti da prova valida' }));
    await a.user.type(within(dialog()).getByLabelText('Valore (%)'), '75');
    expect(dialog()).toHaveTextContent('È più basso di quello attuale: lo approva un’altra persona.');
    await a.user.type(within(dialog()).getByLabelText('Perché'), 'Due impieghi nuovi entrano a fine anno.');
    await a.user.click(within(dialog()).getByRole('button', { name: 'Proponi il riferimento più basso' }));
    expect(await within(main()).findByRole('status')).toHaveTextContent('Roberto Lombardi (vertice) decide entro il');
  });

  it('auditor: vede la storia dei riferimenti con chi propone; un responsabile di impiego non ha la voce', async () => {
    renderApp('/confronto', U.elena);
    await within(main()).findByRole('list', { name: 'Indicatori' });
    expect(within(main()).getByText(/Storia dei riferimenti/)).toBeInTheDocument();
    expect(main()).toHaveTextContent('proposto da Laura Conti');
    expect(within(main()).queryByRole('button', { name: /Imposta un riferimento|Cambia il riferimento/ })).not.toBeInTheDocument();
  });
});

describe('Esperienze d’uso e Cultura e adesione (cul-0.1.2)', () => {
  it('esperienze: elenco senza autori, racconto in cinque campi, «Le mie esperienze» con la nota di restituzione', async () => {
    renderApp('/esperienze', U.rinaldi);
    const list = await within(main()).findByRole('list', { name: 'Esperienze pubblicate' });
    expect(header()).toHaveTextContent('22 esperienze pubblicate in questo semestre, 7 andate male');
    expect(within(header()).getByRole('button', { name: 'Racconta un’esperienza' })).toBeInTheDocument();
    expect(list).toHaveTextContent('Riassunto delle email di un progetto');
    expect(list.textContent).not.toMatch(/Marco Rinaldi|Giulia Moretti/);
    expect(main()).toHaveTextContent('Contiene il nome di un cliente: toglilo e rinvia');
    expect(within(main()).getByRole('button', { name: 'Correggi e rinvia: Proposta commerciale riscritta' }).closest('details')).toHaveAttribute('open');
    expectPlain(visibleText(main()));
  });

  it('controllo: Compliance pubblica o restituisce, senza toccare il testo; l’autore non compare', async () => {
    const a = renderApp('/esperienze', U.laura);
    await within(main()).findByRole('list', { name: 'Da controllare' });
    expect(header()).toHaveTextContent('Tocca a te: controlla 2 esperienze prima della pubblicazione');
    const checks = within(main()).getByRole('list', { name: 'Da controllare' });
    expect(checks.textContent).not.toMatch(/Giulia|Paolo/);
    await a.user.click(within(checks).getByRole('button', { name: 'Pubblica: Bozza di risposta a un fornitore' }));
    await waitFor(() => expect(culDb.exps.find((e) => e.title === 'Bozza di risposta a un fornitore')?.status).toBe('published'));
  });

  it('cultura: il CAIO pubblica i risultati caricati da HR; percezioni ed esperienze affiancate, aree in ordine alfabetico', async () => {
    const a = renderApp('/cultura', U.franco);
    expect(await screen.findByRole('heading', { level: 1, name: 'Cultura e adesione' })).toBeInTheDocument();
    await within(main()).findByText(/Percezioni, secondo semestre 2026/);
    expect(header()).toHaveTextContent('Tocca a te: pubblica i risultati caricati da un’altra persona');
    expect(main()).toHaveTextContent('Hanno risposto 238 persone su 412 (58%).');
    await a.user.click(within(header()).getByRole('button', { name: 'Pubblica i risultati' }));
    await waitFor(() => expect(culDb.survey?.status).toBe('published'));
    expectPlain(visibleText(main()));
  });

  it('cultura: HR che ha caricato non pubblica (niente pulsante); il vertice non vede le domande una per una', async () => {
    renderApp('/cultura', U.davide);
    await within(main()).findByText(/Percezioni, secondo semestre 2026/);
    expect(within(header()).queryByRole('button', { name: 'Pubblica i risultati' })).not.toBeInTheDocument();
    expect(within(main()).getByRole('button', { name: 'Scarta i risultati caricati' })).toBeInTheDocument();
  });
});

describe('Collegamenti con altri sistemi (col-0.1.0)', () => {
  it('Security: tocca a lui decidere il collegamento in attesa; l’indirizzo non compare mai, solo il dominio e quattro cifre', async () => {
    const a = renderApp('/collegamenti', U.paolo);
    const list = await within(main()).findByRole('list', { name: 'Collegamenti' });
    expect(header()).toHaveTextContent('1 collegamento attivo · 1 aspetta la tua approvazione');
    expect(header()).toHaveTextContent('Tocca a te: decidi il collegamento');
    expect(list).toHaveTextContent('…webhook.office.com · …a91f');
    expect(list.textContent).not.toMatch(/https:\/\//);
    await a.user.click(within(header()).getByRole('button', { name: 'Decidi il collegamento' }));
    expect(dialog()).toHaveTextContent('Usciranno solo un tipo di avviso, senza nomi');
    await a.user.click(within(dialog()).getByLabelText('Approva il collegamento'));
    await a.user.type(within(dialog()).getByLabelText('Perché'), 'Avvisi senza nomi verso il canale acquisti.');
    await a.user.click(within(dialog()).getByRole('button', { name: 'Approva il collegamento' }));
    await waitFor(() => expect(colDb.conns.find((c) => c.code === 'COL-02')?.status).toBe('active'));
  });

  it('il CAIO che ha chiesto il collegamento non lo decide; vede il registro con il testo esatto inviato', async () => {
    const a = renderApp('/collegamenti', U.franco);
    const list = await within(main()).findByRole('list', { name: 'Collegamenti' });
    expect(within(list).queryByRole('button', { name: /Decidi il collegamento/ })).not.toBeInTheDocument();
    expect(header()).toHaveTextContent('Tocca a Paolo Greco');
    await a.user.click(within(list).getAllByText(/Che cosa è stato inviato/)[0]);
    expect(await within(list).findByText(/AI Governance Hub — C’è una decisione da prendere \(Incidenti\)/)).toBeInTheDocument();
    expectPlain(visibleText(main()));
  });
});
