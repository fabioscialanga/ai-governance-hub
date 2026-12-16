import { describe, expect, it } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { renderApp } from '../../test/render';
import { expectPlain, visibleText } from '../../test/plainWords';
import { server } from '../../mocks/server';
import { U } from '../../mocks/data';
import { INI, iniDb } from '../../mocks/initiatives';

const nav = () => screen.getByRole('navigation', { name: 'Navigazione principale' });
const main = () => screen.getByRole('main');
const header = () => main().querySelector('header.sh') as HTMLElement;
const dialog = () => screen.getByRole('dialog');
const ago = (days: number) => new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);

describe('Iniziative e valore · elenco', () => {
  it('CAIO: intestazione con una sola azione, «Da fare per te», righe in parole, nessun codice a schermo', async () => {
    renderApp('/iniziative', U.franco);
    expect(await screen.findByRole('heading', { level: 1, name: 'Iniziative e valore' })).toBeInTheDocument();
    await within(main()).findByRole('list', { name: 'Iniziative' });
    expect(header()).toHaveTextContent('Tocca a te: rileva il valore di partenza di «Selezione dei candidati più rapida»');
    expect(within(header()).getByRole('link', { name: /Rileva il valore di partenza/ })).toHaveAttribute('href', `/iniziative/${INI.cv}`);
    const todo = within(main()).getByRole('list', { name: 'Da fare per te' });
    expect(todo).toHaveTextContent('Perché tocca a te: non hai proposto l’iniziativa');
    const rows = within(main()).getByRole('list', { name: 'Iniziative' });
    expect(rows).toHaveTextContent('Pratiche lavorate più in fretta');
    expect(rows).toHaveTextContent('ora tocca a Roberto Lombardi (vertice)');
    expect(main().textContent).not.toMatch(/INI-2026/);
    expectPlain(visibleText(main()));
  });

  it('menu: un gruppo ripiegabile «Valore e cultura» (M20: uno dei sette gruppi di «Tutti i presidi»); si apre da solo quando ci si trova dentro', async () => {
    const a = renderApp('/', U.franco);
    const toggle = await within(nav()).findByRole('button', { name: /Valore e cultura/ });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(within(nav()).queryByRole('link', { name: 'Iniziative e valore' })).not.toBeInTheDocument();
    await a.user.click(toggle);
    expect(within(nav()).getByRole('link', { name: 'Iniziative e valore' })).toHaveAttribute('href', '/iniziative');
    // M19: Confronto, Esperienze d'uso e Cultura hanno le loro schermate e stanno nello stesso gruppo; Impronta ambientale no
    for (const name of ['Confronto', 'Esperienze d’uso', 'Cultura e adesione']) expect(within(nav()).getByRole('link', { name })).toBeInTheDocument();
    expect(within(nav()).queryByRole('link', { name: 'Impronta ambientale' })).not.toBeInTheDocument();
    a.unmount();
    renderApp(`/iniziative/${INI.pratiche}`, U.franco);
    expect(await within(nav()).findByRole('button', { name: /Valore e cultura/ })).toHaveAttribute('aria-expanded', 'true');
  });

  it('elenco vuoto: chi può proporre ha il pulsante e sa che bastano quattro campi', async () => {
    server.use(http.get('*/api/v1/initiatives', () => HttpResponse.json({ status: { headline: '' }, todo: [], items: [], numbers: {}, permissions: { canPropose: true }, visibility: 'full' })));
    renderApp('/iniziative', U.laura);
    expect(await within(main()).findByText('Nessuna iniziativa aperta')).toBeInTheDocument();
    expect(within(main()).getByText(/Proponi la prima: titolo, a che cosa serve, processo e impieghi/)).toBeInTheDocument();
    expect(within(header()).getByRole('button', { name: 'Proponi un’iniziativa' })).toBeInTheDocument();
    expect(header()).toHaveTextContent('Nessuna iniziativa aspetta te');
  });

  it('elenco vuoto per chi non propone (audit): niente pulsante, dice che cosa vedrà', async () => {
    server.use(http.get('*/api/v1/initiatives', () => HttpResponse.json({ status: { headline: '' }, todo: [], items: [], numbers: {}, permissions: { canPropose: false }, visibility: 'full' })));
    renderApp('/iniziative', U.elena);
    expect(await within(main()).findByText(/Quando qualcuno proporrà un’iniziativa, la vedrai qui/)).toBeInTheDocument();
    expect(within(main()).queryByRole('button', { name: 'Proponi un’iniziativa' })).not.toBeInTheDocument();
  });

  it('server che non dichiara la funzione: voce assente e pagina «In arrivo», nessuna chiamata', async () => {
    const calls: string[] = [];
    server.events.on('request:start', ({ request }) => {
      if (/\/api\/v1\/initiatives/.test(request.url)) calls.push(request.url);
    });
    server.use(
      http.get('*/api/v1/modules', () => HttpResponse.json([
        { key: 'registry', label: 'Registro', active: true, alwaysOn: true },
        { key: 'value', label: 'Iniziative e valore', active: true, alwaysOn: false },
      ])),
    );
    renderApp('/iniziative', U.franco);
    expect(await screen.findByText(/^In arrivo: non è ancora disponibile su questa installazione/)).toBeInTheDocument();
    await within(nav()).findByRole('link', { name: 'Impieghi AI' });
    expect(within(nav()).queryByRole('button', { name: /Valore e cultura/ })).not.toBeInTheDocument();
    expect(calls).toEqual([]);
    server.events.removeAllListeners();
  });

  it('server con la funzione ma la rotta non ancora pronta (501): «In arrivo», senza errori', async () => {
    server.use(http.get('*/api/v1/initiatives', () => HttpResponse.json({ error: { code: 'NOT_IMPLEMENTED', message: 'x', details: {} } }, { status: 501 })));
    renderApp('/iniziative', U.franco);
    expect(await screen.findByText(/^In arrivo: non è ancora disponibile su questa installazione/)).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('errore del server: dice di riprovare, con il pulsante', async () => {
    server.use(http.get('*/api/v1/initiatives', () => HttpResponse.json({ error: { code: 'INTERNAL', message: 'x', details: {} } }, { status: 500 })));
    renderApp('/iniziative', U.franco);
    expect(await within(main()).findByRole('button', { name: /Riprova/ })).toBeInTheDocument();
    expect(header()).toHaveTextContent('Non riesco a leggere le iniziative');
  });
});

describe('Iniziative e valore · scheda', () => {
  it('«chi propone non approva» è scritto a schermo, con i nomi', async () => {
    renderApp(`/iniziative/${INI.clienti}`, U.franco);
    expect(await screen.findByRole('heading', { level: 1, name: 'Risposte ai clienti più veloci' })).toBeInTheDocument();
    expect(header()).toHaveTextContent('Proposta da Chiara Bassi. Decide Roberto Lombardi (vertice): chi propone non approva; valore di partenza e misure li registra un’altra persona.');
    expect(header()).toHaveTextContent('Tocca a Roberto Lombardi (vertice)');
    expectPlain(visibleText(main()));
  });

  it('chi ha proposto non vede «Approva»: l’azione è solo di chi decide', async () => {
    renderApp(`/iniziative/${INI.clienti}`, U.chiara);
    await screen.findByRole('heading', { level: 1, name: 'Risposte ai clienti più veloci' });
    expect(screen.queryByRole('button', { name: /Approva/ })).not.toBeInTheDocument();
    expect(header()).toHaveTextContent('chi propone non approva');
  });

  it('percorso buono: Sara propone dallo spunto del registro, completa il caso; Laura rileva il valore di partenza; Sara invia; Roberto approva', async () => {
    // 1. Sara propone, partendo dallo spunto «Sintesi riunioni»
    let a = renderApp('/iniziative', U.sara);
    await a.user.click(await screen.findByRole('button', { name: 'Proponi un’iniziativa' }));
    await a.user.click(await within(dialog()).findByRole('button', { name: /Usa questo/ }));
    expect(within(dialog()).getByLabelText('Titolo')).toHaveValue('Sintesi delle riunioni commerciali');
    await a.user.type(within(dialog()).getByLabelText('A che cosa serve per l’organizzazione'), 'Preparare prima le riunioni commerciali');
    await a.user.click(within(dialog()).getByRole('button', { name: 'Crea la bozza' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Sintesi delle riunioni commerciali' })).toBeInTheDocument();
    expect(header()).toHaveTextContent('Tocca a te: completa il caso');
    const id = [...iniDb.initiatives.values()].find((i) => i.title === 'Sintesi delle riunioni commerciali')!.id;

    // 2. Senza AI, un costo, uno zero motivato, il beneficio principale
    const checks = within(main()).getByRole('list', { name: 'Che cosa serve per inviare' });
    await a.user.click(within(checks).getByRole('button', { name: 'Scrivilo' }));
    await a.user.type(within(dialog()).getByLabelText('Senza AI…'), 'Un collega preparerebbe a mano gli appunti');
    await a.user.click(within(dialog()).getByRole('button', { name: 'Salva' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    await a.user.click(within(main()).getAllByRole('button', { name: 'Aggiungi un costo' })[0]!);
    await a.user.type(within(dialog()).getByLabelText('Quanto (euro)'), '4.000');
    await a.user.click(within(dialog()).getByRole('button', { name: 'Aggiungi il costo' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    await a.user.click(within(main()).getAllByRole('button', { name: 'Aggiungi un costo' })[0]!);
    await a.user.selectOptions(within(dialog()).getByLabelText('Voce'), 'data');
    await a.user.click(within(dialog()).getByRole('radio', { name: /non costa nulla/ }));
    await a.user.type(within(dialog()).getByLabelText('Perché non costa nulla'), 'Usa le registrazioni che già facciamo');
    await a.user.click(within(dialog()).getByRole('button', { name: 'Salva il motivo' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(iniDb.zero.get(`${id}:data`)?.reason).toBe('Usa le registrazioni che già facciamo');

    await a.user.click(within(main()).getAllByRole('button', { name: /Aggiungi il beneficio/ })[0]!);
    await a.user.type(within(dialog()).getByLabelText('Che cosa si misura'), 'Minuti per preparare una riunione');
    await a.user.type(within(dialog()).getByLabelText('Unità'), 'minuti');
    await a.user.type(within(dialog()).getByLabelText('Obiettivo'), '15');
    await a.user.type(within(dialog()).getByLabelText('Come si misura'), 'Media mensile dichiarata dal gruppo commerciale');
    await a.user.click(within(dialog()).getByRole('button', { name: 'Aggiungi il beneficio' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    // le altre voci di costo (stesse finestre): si scrivono direttamente nei dati finti
    for (const c of ['licences_services', 'people_consulting', 'integration', 'operations', 'decommissioning', 'compliance'])
      iniDb.costs.push({ id: `x-${c}`, initiativeId: id, category: c, nature: 'one_off', kind: 'planned', period: '2026', amountEur: 1000, enteredBy: U.sara });
    a.unmount();

    // 3. Laura (Compliance, non è parte) rileva il valore di partenza
    a = renderApp(`/iniziative/${id}`, U.laura);
    await screen.findByText(/Tocca a te: rileva il valore di partenza/);
    await a.user.click(within(header()).getByRole('button', { name: 'Rileva il valore di partenza' }));
    expect(within(dialog()).getByText(/Lo rilevi tu perché non hai proposto l’iniziativa/)).toBeInTheDocument();
    await a.user.type(within(dialog()).getByLabelText('Valore (minuti)'), '25');
    await a.user.type(within(dialog()).getByLabelText('Periodo'), 'novembre 2026');
    await a.user.type(within(dialog()).getByLabelText('Da dove viene il dato'), 'Sondaggio del gruppo commerciale');
    await a.user.click(within(dialog()).getByRole('button', { name: 'Registra il valore' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(await within(main()).findByText(/Da 25 a 15 minuti \(partenza: novembre 2026, rilevata da Laura Conti\)/)).toBeInTheDocument();
    a.unmount();

    // 4. Sara invia: decide il vertice
    a = renderApp(`/iniziative/${id}`, U.sara);
    await a.user.click(await screen.findByRole('button', { name: 'Invia per la decisione' }));
    expect(await screen.findByText(/Tocca a Roberto Lombardi \(vertice\)/)).toBeInTheDocument();
    a.unmount();

    // 5. Roberto approva, con la motivazione
    a = renderApp(`/iniziative/${id}`, U.roberto);
    await a.user.click(await screen.findByRole('button', { name: 'Approva o rinvia' }));
    await a.user.click(within(dialog()).getByRole('radio', { name: 'Approva' }));
    await a.user.type(within(dialog()).getByRole('textbox'), 'Costi contenuti e confronto chiaro');
    await a.user.click(within(dialog()).getByRole('button', { name: 'Conferma la decisione' }));
    await waitFor(() => expect(iniDb.initiatives.get(id)!.status).toBe('approved'));
    expect(await within(main()).findByText(/Approvata: la prima misura è il/)).toBeInTheDocument();
  }, 60000);

  it('misura troppo presto: l’errore dice la data, in parole', async () => {
    const i = iniDb.initiatives.get(INI.clienti)!;
    i.status = 'approved';
    for (const b of iniDb.benefits.values()) if (b.initiativeId === i.id) b.firstMeasureOn = ago(1);
    const a = renderApp(`/iniziative/${INI.clienti}`, U.laura);
    await a.user.click(await screen.findByRole('button', { name: 'Registra la misura' }));
    await a.user.type(within(dialog()).getByLabelText('Periodo misurato'), 'novembre 2026');
    await a.user.type(within(dialog()).getByLabelText(/Valore osservato/), '3');
    await a.user.type(within(dialog()).getByLabelText(/Valore di confronto/), '5');
    await a.user.type(within(dialog()).getByLabelText('Da dove viene il dato'), 'Gestionale del servizio clienti');
    fireEvent.change(within(dialog()).getByLabelText('Data della misura'), { target: { value: ago(3) } });
    await a.user.click(within(dialog()).getByRole('button', { name: 'Registra la misura' }));
    const alert = await within(dialog()).findByRole('alert');
    expect(alert).toHaveTextContent(/Da sistemare: È presto: la prima misura è il/);
    expectPlain(alert.textContent ?? '');
  });

  it('chi è parte non registra: l’errore del server spiega perché, in parole', async () => {
    server.use(
      http.post('*/api/v1/initiatives/:id/benefits/:bid/baseline', () =>
        HttpResponse.json({ error: { code: 'SEGREGATION_OF_DUTIES', message: 'Hai scritto i costi previsti di questa iniziativa: il valore di partenza lo rileva un’altra persona, così il confronto resta credibile.', details: { rule: 'SoD-INI-2', partyReason: 'hai scritto i costi previsti di questa iniziativa' } } }, { status: 403 }),
      ),
    );
    const a = renderApp(`/iniziative/${INI.cv}`, U.laura);
    await a.user.click(await screen.findByRole('button', { name: 'Rileva il valore di partenza' }));
    await a.user.type(within(dialog()).getByLabelText('Valore (giorni)'), '35');
    await a.user.type(within(dialog()).getByLabelText('Periodo'), '2026');
    await a.user.type(within(dialog()).getByLabelText('Da dove viene il dato'), 'Gestionale del personale');
    await a.user.click(within(dialog()).getByRole('button', { name: 'Registra il valore' }));
    const alert = await within(dialog()).findByRole('alert');
    expect(alert).toHaveTextContent('Questo passo non tocca a te.');
    expect(alert).toHaveTextContent(/costi previsti/);
    expectPlain(alert.textContent ?? '');
  });

  it('caso incompleto all’invio: elenca che cosa manca, senza codici', async () => {
    server.use(
      http.post('*/api/v1/initiatives/:id/submit', () =>
        HttpResponse.json({ error: { code: 'GATE_NOT_SATISFIED', message: 'Il caso non è ancora completo.', details: { unmet: [{ key: 'baseline_ready', label: 'Valore di partenza registrato per ogni beneficio', detail: 'Lo rileva una persona che non ha proposto l’iniziativa.' }] } } }, { status: 409 }),
      ),
    );
    // la bozza di Selezione CV con il valore di partenza già scritto: Giulia vede «Invia»
    for (const b of iniDb.benefits.values()) if (b.initiativeId === INI.cv) Object.assign(b, { baselineValue: 35, baselinePeriod: '2026', baselineSource: 'x', baselineRecordedBy: U.laura });
    const a = renderApp(`/iniziative/${INI.cv}`, U.giulia);
    await a.user.click(await screen.findByRole('button', { name: 'Invia per la decisione' }));
    const alert = await within(main()).findByRole('alert');
    expect(alert).toHaveTextContent('Il caso non è ancora completo. Mancano queste cose:');
    expect(alert).toHaveTextContent('Valore di partenza registrato per ogni beneficio: Lo rileva una persona che non ha proposto l’iniziativa.');
    expectPlain(alert.textContent ?? '');
  });

  it('riesame: Roberto sceglie l’esito guardando avanti; l’iniziativa torna in misura', async () => {
    const a = renderApp(`/iniziative/${INI.pratiche}`, U.roberto);
    await screen.findByRole('heading', { level: 1, name: 'Pratiche lavorate più in fretta' });
    expect(main()).toHaveTextContent('9 minuti in meno rispetto al confronto, il 75% dell’obiettivo');
    await a.user.click(within(header()).getByRole('button', { name: 'Decidi il riesame' }));
    expect(within(dialog()).getByText(/i soldi già spesi non tornano/)).toBeInTheDocument();
    await a.user.click(within(dialog()).getByRole('radio', { name: 'Sì' }));
    await a.user.click(within(dialog()).getByRole('radio', { name: 'Prosegui' }));
    await a.user.type(within(dialog()).getByRole('textbox'), 'Il tempo scende come previsto, quasi');
    await a.user.click(within(dialog()).getByRole('button', { name: 'Conferma l’esito' }));
    await waitFor(() => expect(iniDb.initiatives.get(INI.pratiche)!.status).toBe('approved'));
  });

  it('id inesistente: «non trovata», con il ritorno all’elenco', async () => {
    renderApp('/iniziative/00000000-0000-4000-8000-000000000000', U.franco);
    expect(await screen.findByRole('heading', { level: 1, name: 'Iniziativa non trovata' })).toBeInTheDocument();
    expect(within(header()).getByRole('link', { name: 'Vai alle iniziative' })).toHaveAttribute('href', '/iniziative');
  });

  it('il vertice vede il caso senza i costi, in parole semplici', async () => {
    renderApp(`/iniziative/${INI.pratiche}`, U.roberto);
    await screen.findByRole('heading', { level: 1, name: 'Pratiche lavorate più in fretta' });
    expect(within(main()).queryByText(/Quanto costa/)).not.toBeInTheDocument();
    expectPlain(visibleText(main()));
  });
});
