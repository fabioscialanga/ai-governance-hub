/**
 * M22 · revisione UX in 32 interventi, prima tappa (P1). Ogni «Verifica» della revisione che si può automatizzare è
 * un caso qui sotto; i numeri attesi si leggono dai dati finti, non si scrivono a mano.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { renderApp } from '../test/render';
import { server } from '../mocks/server';
import { db, U } from '../mocks/data';
import { OTASK, PT, ovDb } from '../mocks/oversight';
import { INC, incDb } from '../mocks/incidents';
import { __resetThemeForTests, setTheme } from '../theme';
import { __setLangForTests, tp } from '../i18n';
import { EN } from '../i18n/en';
import { clock, countdown, dayCountdown, durationText } from '../lib/countdown';
import { periodText } from './oversight/oversightText';
import { StoryForm } from './wizard/StoryForm';
import { wizardDb } from '../mocks/wizard';

// i casi in viola non devono lasciare l'aspetto agli altri (il setup comune non lo riporta al classico)
afterEach(() => __resetThemeForTests());

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const header = () => document.querySelector('header.sh') as HTMLElement;

describe('UX-01 · UX-02 · la priorità della dashboard (aspetto viola)', () => {
  it('titolo con azione e oggetto, il motivo in numeri letti dal punto decisionale, «Guarda i numeri e decidi»', async () => {
    setTheme('viola');
    renderApp('/', U.giulia);
    const box = await screen.findByRole('region', { name: /decidi se fermare/i });
    const p = ovDb.points.get(PT.cv01)!;
    const m = ovDb.metrics.filter((x) => x.decisionPointId === p.id).sort((a, b) => b.period.localeCompare(a.period))[0];
    expect(within(box).getByRole('heading', { level: 2 })).toHaveTextContent(`Decidi se fermare «${p.name}»`);
    // «Selezione CV» resta come contesto, sopra il titolo
    expect(box).toHaveTextContent('Selezione CV');
    // G1: parole comuni al posto di «Esame mediano» e «Minimo previsto»
    const facts = await within(box).findByText(/Un esame dura in media/);
    expect(facts).toHaveTextContent(`${cap(periodText(m.period))} · Un esame dura in media ${m.medianReviewSeconds!.ordinary} s · ne servirebbero almeno ${p.minReviewSeconds!.ordinary} s`);
    expect(box).toHaveTextContent('Scaduta il 3 dic 2026');
    expect(within(box).getByRole('link', { name: 'Guarda i numeri e decidi' })).toHaveAttribute('href', `/attivita/${OTASK.cvAlarm}`);
  });

  it('se il tempo mediano manca si legge «Dato non disponibile», mai uno zero', async () => {
    setTheme('viola');
    for (const m of ovDb.metrics.filter((x) => x.decisionPointId === PT.cv01)) m.medianReviewSeconds = null;
    renderApp('/', U.giulia);
    const box = await screen.findByRole('region', { name: /decidi se fermare/i });
    const facts = await within(box).findByText(/Un esame dura in media/);
    expect(facts).toHaveTextContent('Un esame dura in media Dato non disponibile');
    expect(facts.textContent).not.toMatch(/\b0 s\b/);
  });
});

describe('UX-05 · il dettaglio si apre nel punto giusto', () => {
  it('con elenco e dettaglio impilati il fuoco va al titolo; «Torna alle 4 attività» riporta alla riga di partenza', async () => {
    const { user } = renderApp('/attivita', U.giulia);
    const card = await screen.findByRole('link', { name: /decidi se fermare/i });
    await user.click(card);
    const title = await screen.findByRole('heading', { level: 2, name: /decidi se fermare/i });
    await waitFor(() => expect(document.activeElement).toBe(title));
    const back = screen.getByRole('link', { name: '← Torna alle 4 attività' });
    expect(back).toHaveAttribute('href', '/attivita');
    await user.click(back);
    await waitFor(() => expect(document.activeElement).toHaveAttribute('data-task', OTASK.cvAlarm));
  });

  it('il ritorno conserva la scheda scelta (filtro)', async () => {
    renderApp(`/attivita/${OTASK.cvAlarm}?filtro=waiting`, U.giulia);
    const back = await screen.findByRole('link', { name: /^← (Torna|Tutte)/ });
    expect(back).toHaveAttribute('href', '/attivita?filtro=waiting');
  });
});

describe('UX-06 · UX-13 · UX-14 · UX-15 · il punto decisionale', () => {
  it('stato della regola e allarme distinti; ottobre e novembre in due blocchi; tempo mediano prima, con la soglia', async () => {
    renderApp(`/sorveglianza/punti/${PT.cv01}`, U.giulia);
    await screen.findByRole('heading', { level: 1, name: 'Scarto automatico dei candidati' });
    const p = ovDb.points.get(PT.cv01)!;
    const m = ovDb.metrics.filter((x) => x.decisionPointId === p.id).sort((a, b) => b.period.localeCompare(a.period))[0];
    // UX-13: «Approvato» era lo stato della regola (status del punto, approvata da Franco il 20/11), non dell'allarme
    expect(p.status).toBe('approved');
    expect(header()).toHaveTextContent('Regola di controllo approvata con condizioni');
    expect(header()).toHaveTextContent('Allarme aperto · Esame troppo rapido');

    const op = screen.getByRole('region', { name: 'I numeri del controllo' });
    // UX-14: il mese senza dati è un'assenza, a parte; le misure parlano tutte dello stesso mese
    const missing = within(op).getByRole('group', { name: /Dati mancanti/ });
    const last = within(op).getByRole('group', { name: /Ultimo periodo disponibile/ });
    expect(missing).toHaveTextContent(`${cap(periodText('2026-11'))} · Dati mancanti`);
    expect(missing).not.toHaveTextContent('Non ancora');
    expect(within(missing).getByRole('button', { name: `Carica i dati di ${periodText('2026-11')}` })).toBeInTheDocument();
    expect(last).toHaveTextContent(`${cap(periodText(m.period))} · Ultimo periodo disponibile`);
    expect(within(last).getByRole('list', { name: `Segnali di ${periodText(m.period)}` })).toBeInTheDocument();

    // UX-15: tempo mediano e minimo previsto scritti per esteso (si leggono senza la barra), poi copertura ed esiti
    const facts = last.querySelector('.ovs-big') as HTMLElement;
    const text = facts.textContent ?? '';
    expect(text).toContain(`Tempo mediano d’esame: ${m.medianReviewSeconds!.ordinary} s`);
    expect(text).toContain(`Minimo previsto per questo controllo: ${p.minReviewSeconds!.ordinary} s`);
    expect(text.indexOf('Tempo mediano')).toBeLessThan(text.indexOf('decisioni esaminate'));
    expect(text).toContain(`${m.reviewed} su ${m.totalCritical} decisioni esaminate da una persona`);
    expect(text).toContain('dice quante sono state esaminate, non quanto bene');
    expect(text).not.toContain('(100%)');
    expect(text).toContain(`${m.deviations} esito modificato su ${m.reviewed} · 0,3%`);
    expect(facts.querySelector('svg.ovs-time__bar')).toHaveAttribute('aria-hidden', 'true');

    // UX-06: misura e soglia sono dati; la frase chiede di verificare, non conclude
    expect(op.textContent).not.toContain('Un esame reale non è possibile');
    // UX-14: niente coppia «Il controllo è reale? / Non ancora»; l'allarme accanto alla misura si dice una volta sola
    expect(op.textContent).not.toMatch(/Non ancora|Il controllo è reale/);
    expect(op.textContent?.match(/esame troppo rapido|tempo mediano \(/gi)).toHaveLength(1);
    expect(op.querySelector('.ovs-verdict')).toBeNull();
    expect(header()).toHaveTextContent('ne servirebbero almeno 45');
    expect(within(last).getByRole('list', { name: /^Segnali di/ })).toHaveTextContent('Il tempo mediano (9 s) è inferiore al minimo previsto (45 s). Verifica se il controllo è stato svolto in modo adeguato.');
    expect(last).toHaveTextContent('La valutazione spetta a Giulia Moretti, che può sospendere: i dati segnalano, non decidono.');
  });
});

describe('UX-08 · la conferma della valutazione', () => {
  async function openDialog() {
    const r = renderApp(`/attivita/${OTASK.cvAlarm}`, U.giulia);
    await r.user.click(await screen.findByRole('button', { name: 'Registra la valutazione' }));
    const dialog = await screen.findByRole('dialog');
    await r.user.type(within(dialog).getByLabelText('Motivazione (obbligatoria)'), 'Sospendo finché la verifica anticipata non conferma i tempi.');
    await r.user.click(within(dialog).getByRole('button', { name: 'Rileggi prima di registrare' }));
    return { ...r, dialog: await screen.findByRole('dialog') };
  }

  it('prima di registrare mostra progetto, periodo, esito, motivazione e conseguenza; «Torna e modifica» conserva il testo', async () => {
    const { user, dialog } = await openDialog();
    const sum = dialog.querySelector('dl[aria-label="Riepilogo"]') as HTMLElement;
    expect(sum).toHaveTextContent('ProgettoSelezione CV');
    expect(sum).toHaveTextContent(`Periodo${periodText('2026-10')}`);
    expect(sum).toHaveTextContent('EsitoAllarme valutato');
    expect(sum).toHaveTextContent('Sospendo finché la verifica anticipata non conferma i tempi.');
    expect(sum).toHaveTextContent('Conseguenza');
    await user.click(within(dialog).getByRole('button', { name: 'Torna e modifica' }));
    expect(within(await screen.findByRole('dialog')).getByLabelText('Motivazione (obbligatoria)')).toHaveValue('Sospendo finché la verifica anticipata non conferma i tempi.');
  });

  it('un doppio clic manda una sola richiesta; il successo compare solo dopo la risposta del server', async () => {
    let calls = 0;
    const count = ({ request }: { request: Request }) => {
      if (request.method === 'POST' && /\/tasks\/[^/]+\/complete$/.test(new URL(request.url).pathname)) calls++;
    };
    server.events.on('request:start', count);
    try {
      const { dialog } = await openDialog();
      const confirm = within(dialog).getByRole('button', { name: 'Registra la valutazione' });
      fireEvent.click(confirm);
      fireEvent.click(confirm);
      expect(await screen.findByText('Valutazione registrata.')).toBeInTheDocument();
      expect(calls).toBe(1);
    } finally {
      server.events.removeListener('request:start', count);
    }
  });

  it('con un errore del server il testo resta e non compare nessun messaggio di successo', async () => {
    server.use(http.post('*/api/v1/tasks/:id/complete', () => HttpResponse.json({ error: { code: 'INTERNAL', message: 'Errore di prova' } }, { status: 500 })));
    const { user, dialog } = await openDialog();
    await user.click(within(dialog).getByRole('button', { name: 'Registra la valutazione' }));
    expect(await within(dialog).findByRole('alert')).toBeInTheDocument();
    expect(screen.queryByText('Valutazione registrata.')).not.toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Torna e modifica' }));
    expect(within(screen.getByRole('dialog')).getByLabelText('Motivazione (obbligatoria)')).toHaveValue('Sospendo finché la verifica anticipata non conferma i tempi.');
  });
});

describe('UX-09 · singolare, plurale e zero', () => {
  const KEYS = [
    'Un incidente aperto riguarda un tuo impiego AI.|{count} incidenti aperti riguardano i tuoi impieghi AI.|Nessun incidente aperto riguarda i tuoi impieghi AI.',
    '{count} esito modificato su {total}|{count} esiti modificati su {total}|Nessun esito modificato su {total}',
    'Vedi l’attività in «Le mie attività»|Vedi tutte le {count} in «Le mie attività»',
    'Notifiche: {count} da leggere|Notifiche: {count} da leggere',
    '{count} voce|{count} voci',
    'Torna all’attività|Torna alle {count} attività',
  ];
  it('in italiano: 0, 1, 2 e 11', () => {
    expect(tp(KEYS[0], 0)).toBe('Nessun incidente aperto riguarda i tuoi impieghi AI.');
    expect(tp(KEYS[0], 1)).toBe('Un incidente aperto riguarda un tuo impiego AI.');
    expect(tp(KEYS[0], 2)).toBe('2 incidenti aperti riguardano i tuoi impieghi AI.');
    expect(tp(KEYS[0], 11)).toBe('11 incidenti aperti riguardano i tuoi impieghi AI.');
    expect(tp(KEYS[1], 1, { total: 310 })).toBe('1 esito modificato su 310');
    expect(tp(KEYS[1], 0, { total: 310 })).toBe('Nessun esito modificato su 310');
    expect(tp(KEYS[1], 11, { total: 310 })).toBe('11 esiti modificati su 310');
    expect(tp(KEYS[2], 1)).toBe('Vedi l’attività in «Le mie attività»');
    expect(tp(KEYS[2], 11)).toBe('Vedi tutte le 11 in «Le mie attività»');
    expect(tp(KEYS[4], 1)).toBe('1 voce');
    expect(tp(KEYS[4], 12)).toBe('12 voci');
    expect(tp(KEYS[5], 1)).toBe('Torna all’attività');
    expect(tp(KEYS[5], 4)).toBe('Torna alle 4 attività');
    // giorni di ritardo (scadenze a giorni) e durate dei termini in ore
    const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString();
    expect(dayCountdown(day(-1))?.text).toBe('scaduta da 1 giorno');
    expect(dayCountdown(day(-2))?.text).toBe('scaduta da 2 giorni');
    expect(dayCountdown(day(-11))?.text).toBe('scaduta da 11 giorni');
    expect(durationText(1)).toBe('1 minuto');
    expect(durationText(11)).toBe('11 minuti');
  });

  it('in inglese: 0, 1, 2 e 11, dal catalogo', () => {
    __setLangForTests('en', EN);
    try {
      expect(tp(KEYS[0], 0)).toBe('No open incident concerns your AI uses.');
      expect(tp(KEYS[0], 1)).toBe('One open incident concerns one of your AI uses.');
      expect(tp(KEYS[0], 2)).toBe('2 open incidents concern your AI uses.');
      expect(tp(KEYS[0], 11)).toBe('11 open incidents concern your AI uses.');
      expect(tp(KEYS[1], 1, { total: 310 })).toBe('1 outcome changed out of 310');
      expect(tp(KEYS[1], 2, { total: 310 })).toBe('2 outcomes changed out of 310');
      expect(tp(KEYS[2], 1)).toBe('See the task in “My tasks”');
      expect(tp(KEYS[2], 11)).toBe('See all 11 in “My tasks”');
      expect(tp(KEYS[3], 1)).toBe('Notifications: 1 unread');
      expect(tp(KEYS[4], 1)).toBe('1 item');
      expect(tp(KEYS[4], 11)).toBe('11 items');
      expect(tp(KEYS[5], 1)).toBe('Back to the task');
      expect(tp(KEYS[5], 11)).toBe('Back to the 11 tasks');
    } finally {
      __setLangForTests('it');
    }
  });

  it('la pagina «Incidenti» di Giulia usa la frase giusta per il numero di incidenti aperti', async () => {
    renderApp('/incidenti', U.giulia);
    await waitFor(() => expect(header()).toHaveTextContent('2 incidenti aperti riguardano i tuoi impieghi AI.'));
    expect(header().textContent).not.toMatch(/(^|[\s.])ti riguardano/);
  });
});

describe('UX-10 · UX-11 · UX-12 · incidenti: una frase per lo stato, ritardo e gravità separati', () => {
  function overdueTriage(days: number) {
    const inc = incDb.incidents.get(INC.selezioneCv)!;
    inc.triageDueAt = new Date(Date.now() - days * 86_400_000 - 5 * 60_000).toISOString();
    return inc.triageDueAt;
  }

  it('nessun riquadro vuoto «Da fare per te»; «Nessuna azione richiesta a te» una volta sola; «Segnala un problema» resta', async () => {
    renderApp('/incidenti', U.giulia);
    await waitFor(() => expect(header()).toHaveTextContent('Nessuna azione richiesta a te'));
    expect(screen.queryByRole('heading', { name: 'Da fare per te' })).not.toBeInTheDocument();
    expect(screen.getAllByText(/Nessuna azione richiesta a te/)).toHaveLength(1);
    expect(document.body.textContent).not.toContain('tu non devi fare niente');
    expect(screen.getAllByRole('button', { name: 'Segnala un problema' }).length).toBeGreaterThan(0);
  });

  it('il ritardo ha la sua riga, la gravità resta «non ancora valutata», tutto nella stessa scheda', async () => {
    overdueTriage(10);
    renderApp('/incidenti', U.giulia);
    const title = await screen.findByText('Punteggi più bassi per le candidature con titoli di studio esteri');
    const row = title.closest('li') as HTMLElement;
    expect(within(row).getByText('Da classificare', { selector: '.badge' })).toBeInTheDocument();
    expect(row).toHaveTextContent('Classificazione scaduta da 10 giorni');
    expect(row).toHaveTextContent('Gravità non ancora valutata');
    expect(row).toHaveTextContent('Assegnato a Paolo Greco');
    expect(row.textContent).not.toMatch(/gravità (alta|critica)/i);
  });

  it('termine superato al passato, con data e ora dallo stesso termine; resta il perché Giulia non classifica', async () => {
    const due = overdueTriage(10);
    renderApp(`/incidenti/${INC.selezioneCv}`, U.giulia);
    await waitFor(() => expect(header()).toHaveTextContent('Assegnato a Paolo Greco (Security).'));
    // la frase è quella del server (contratto 0.28.0): mese per esteso, ora di Roma
    const dm = new Intl.DateTimeFormat('it-IT', { timeZone: 'Europe/Rome', day: 'numeric', month: 'long' }).format(new Date(due));
    expect(header()).toHaveTextContent(`Termine scaduto il ${dm} alle ${clock(due)} (da 10 giorni).`);
    expect(header()).toHaveTextContent('Non puoi classificarlo tu perché sei responsabile di Selezione CV.');
    // la scadenza si dice una volta sola
    expect(header().textContent?.match(/Termine/g)).toHaveLength(1);
    expect(header().textContent).not.toContain('entro le');
  });

  it('termine non ancora passato: «Termine: oggi alle 16:40 (mancano 6 ore)», una volta sola', async () => {
    renderApp(`/incidenti/${INC.selezioneCv}`, U.giulia);
    await waitFor(() => expect(header()).toHaveTextContent('Assegnato a Paolo Greco (Security).'));
    const due = incDb.incidents.get(INC.selezioneCv)!.triageDueAt!;
    expect(countdown(due)!.overdue).toBe(false);
    expect(header().textContent).toMatch(new RegExp(`Termine: oggi alle ${clock(due)} \\(mancan?o? [^)]+\\)\\.`));
    expect(header().textContent?.match(/Termine|Scadenza/g)).toHaveLength(1);
    expect(header().textContent).not.toContain('Il termine è entro');
  });
});

describe('UX-17 · i due totali del riquadro nel registro', () => {
  it('quattro attività su un impiego: «Selezione CV · 4 attività», il nome non si ripete nelle righe', async () => {
    renderApp('/sistemi', U.giulia);
    const box = await screen.findByRole('region', { name: 'Selezione CV · 4 attività' });
    const rows = within(box.querySelector('.reg-you__fold') as HTMLElement).getAllByRole('listitem');
    expect(rows).toHaveLength(4);
    for (const r of rows) expect(r.querySelector('span')?.textContent).not.toMatch(/^Selezione CV/);
  });

  it('quattro attività su tre impieghi: «4 attività su 3 impieghi», un gruppo per impiego', async () => {
    const mine = [...db.tasks.values()].filter((x) => x.detail.assigneeId === U.giulia && x.detail.status === 'open' && x.detail.systemId);
    const move = [['30000000-0000-4000-8000-000000000012', 'Supporto Clienti'], ['30000000-0000-4000-8000-000000000013', 'Analisi Documenti']];
    mine.slice(0, 2).forEach((x, i) => Object.assign(x.detail, { systemId: move[i][0], systemName: move[i][1], systemShortName: move[i][1] }));
    renderApp('/sistemi', U.giulia);
    const box = await screen.findByRole('region', { name: '4 attività su 3 impieghi' });
    for (const name of ['Selezione CV', 'Supporto Clienti', 'Analisi Documenti']) {
      const list = within(box).getByRole('list', { name });
      for (const r of within(list).getAllByRole('listitem')) expect(r.querySelector('span')?.textContent?.startsWith(name)).toBe(false);
    }
  });
});

describe('UX-23 · l’avviso accanto al microfono', () => {
  type Rec = { onresult: unknown; onerror: ((e: { error: string }) => void) | null; onend: (() => void) | null; start: () => void; stop: () => void; abort: () => void };
  it('si legge prima di attivare; con il permesso negato si può scrivere e il testo resta', async () => {
    let last: Rec | null = null;
    class FakeRec {
      lang = ''; continuous = false; interimResults = false; onresult = null; onerror: Rec['onerror'] = null; onend: Rec['onend'] = null;
      constructor() { last = this as unknown as Rec; }
      start() {}
      stop() {}
      abort() {}
    }
    (window as unknown as { webkitSpeechRecognition?: unknown }).webkitSpeechRecognition = FakeRec;
    try {
      render(<StoryForm submitLabel="Avanti" pending={false} error={null} onSubmit={() => undefined} />);
      const mic = screen.getByRole('button', { name: 'Detta a voce' });
      const note = screen.getByText('La dettatura può usare un servizio esterno. Evita nomi e dati sanitari.');
      expect(mic).toHaveAttribute('aria-describedby', note.id);
      const box = screen.getByLabelText('Raccontaci il progetto con parole tue');
      fireEvent.change(box, { target: { value: 'Vorremmo riassumere le riunioni.' } });
      fireEvent.click(mic);
      act(() => last?.onerror?.({ error: 'not-allowed' }));
      act(() => last?.onend?.());
      expect(await screen.findByRole('alert')).toBeInTheDocument();
      expect(box).toHaveValue('Vorremmo riassumere le riunioni.');
      expect(box).not.toBeDisabled();
    } finally {
      delete (window as unknown as { webkitSpeechRecognition?: unknown }).webkitSpeechRecognition;
    }
  });
});

describe('UX-29 · lo stesso incidente per due ruoli, con il cambio di profilo', () => {
  it('Giulia vede a chi è assegnato; Paolo può classificare; dopo il cambio non resta niente del profilo di Giulia', async () => {
    const { user, client } = renderApp(`/incidenti/${INC.selezioneCv}`, U.giulia);
    await waitFor(() => expect(header()).toHaveTextContent('Assegnato a Paolo Greco (Security).'));
    expect(screen.queryByRole('button', { name: 'Classifica' })).not.toBeInTheDocument();
    expect(screen.queryByRole('form', { name: 'Classificazione dell’incidente' })).not.toBeInTheDocument();

    await user.selectOptions(await screen.findByLabelText('Utente demo'), U.paolo);
    expect(await screen.findByText('Tocca a te: classificare', { selector: '.sh__actor' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Classifica' })).toBeInTheDocument();
    expect(header().textContent).not.toContain('Non puoi classificarlo tu');
    expect(header().textContent).not.toContain('Assegnato a Paolo Greco');
    // nessun dato del profilo precedente nella cache: ogni chiave porta l'utente, e Giulia non c'è più
    const users = client.getQueryCache().getAll().map((q) => (q.queryKey.at(-1) as { user?: string } | undefined)?.user).filter(Boolean);
    expect(users).not.toContain(U.giulia);
    expect(users).toContain(U.paolo);
  });
});

describe('UX-16 · dal punto decisionale al modulo, senza giri', () => {
  it('«Registra la tua valutazione» apre subito il modulo; «Annulla» riporta al punto decisionale', async () => {
    const { user } = renderApp(`/sorveglianza/punti/${PT.cv01}`, U.giulia);
    const link = (await screen.findAllByRole('link', { name: 'Registra la tua valutazione' }))[0];
    expect(link).toHaveAttribute('href', `/attivita/${OTASK.cvAlarm}?valuta=1`);
    await user.click(link);
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByLabelText('Motivazione (obbligatoria)')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Annulla' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Scarto automatico dei candidati' })).toBeInTheDocument();
  });
});

describe('UX-31 · vuoto, attesa ed errore', () => {
  it('un errore non mostra un falso zero; «Riprova» ricarica l’elenco', async () => {
    let fail = true;
    server.use(http.get('*/api/v1/tasks', () => (fail ? HttpResponse.json({ code: 'internal', message: 'Errore' }, { status: 500 }) : undefined)));
    const { user } = renderApp('/attivita', U.giulia);
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Impossibile caricare le attività.');
    expect(header()).toHaveTextContent('Impossibile caricare le attività: il numero non è disponibile.');
    expect(header().textContent).not.toMatch(/Quando qualcuno avrà bisogno di te/);
    expect(screen.getByRole('button', { name: /^Da fare/ }).textContent).not.toMatch(/· 0/);
    fail = false;
    await user.click(within(alert).getByRole('button'));
    expect(await screen.findByRole('link', { name: /decidi se fermare/i })).toBeInTheDocument();
  });
});

describe('UX-03 · UX-04 · niente liste doppie, banner adatto al carico (aspetto viola)', () => {
  it('la priorità non si ripete sotto «Altre attività»', async () => {
    setTheme('viola');
    renderApp('/', U.giulia);
    const box = await screen.findByRole('region', { name: /decidi se fermare/i });
    const go = within(box).getByRole('link', { name: 'Guarda i numeri e decidi' }).getAttribute('href');
    const acts = await screen.findByRole('region', { name: 'Altre attività' });
    const hrefs = within(acts).queryAllByRole('link').map((a) => a.getAttribute('href'));
    expect(hrefs).not.toContain(go);
  });

  it('a destra «In attesa di altri», con la persona di ogni riga', async () => {
    setTheme('viola');
    renderApp('/', U.paolo);
    const side = await screen.findByRole('region', { name: 'In attesa di altri' });
    await waitFor(() => expect(side.querySelector('ol, p.muted')?.textContent?.trim()).toBeTruthy());
    for (const li of side.querySelectorAll('li')) expect(li.querySelector('.v-prio-list__who')?.textContent).toBeTruthy();
  });

  it('senza attività: «Sei in pari» e il registro; nessun invito al Wizard per chi non può usarlo', async () => {
    setTheme('viola');
    server.use(http.get('*/api/v1/tasks', () => HttpResponse.json({ data: [], total: 0, nextCursor: null })));
    renderApp('/', U.paolo);
    expect(await screen.findByRole('heading', { level: 2, name: 'Sei in pari' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Vai al registro' })).toHaveAttribute('href', '/sistemi');
    expect(screen.queryByRole('link', { name: 'Nuovo progetto con il Wizard' })).not.toBeInTheDocument();
  });
});

describe('UX-18 · il registro emerge anche con attività in sospeso', () => {
  it('«Vai al registro · N» porta alla ricerca; il gruppo delle attività si richiude e il conteggio resta', async () => {
    const { user } = renderApp('/sistemi', U.giulia);
    const go = await screen.findByRole('button', { name: /^Vai al registro · \d+$/ });
    // lo stesso numero dell'intestazione («N impieghi dell’AI sono registrati»)
    expect(go.textContent).toBe(`Vai al registro · ${header().textContent?.match(/(\d+) impieghi dell’AI/)?.[1]}`);
    await user.click(go);
    expect(document.activeElement).toBe(screen.getByRole('searchbox', { name: 'Cerca' }));
    const title = await waitFor(() => { const h = document.getElementById('reg-you-h'); expect(h?.closest('details')).toBeTruthy(); return h!; });
    const fold = title.closest('details')!;
    expect(fold).toHaveAttribute('open');
    await user.click(title);
    expect(fold).not.toHaveAttribute('open');
    expect(title).toBeVisible();
    expect(title.textContent).toMatch(/\d+ attività/);
  });
});

describe('UX-31 · nessun risultato, errore e nuovo tentativo nel registro', () => {
  it('«Nessun risultato per questi filtri» con «Azzera i filtri», che riporta l’elenco', async () => {
    const { user } = renderApp('/sistemi?q=inesistente', U.giulia);
    const empty = await screen.findByText('Nessun risultato per questi filtri.');
    await user.click(within(empty.closest('.state') as HTMLElement ?? document.body).getByRole('button', { name: 'Azzera i filtri' }));
    expect(await screen.findByRole('table')).toBeInTheDocument();
    expect(screen.getByRole('searchbox', { name: 'Cerca' })).toHaveValue('');
  });

  it('un errore non dà un falso «registro vuoto»; «Riprova» conserva i filtri', async () => {
    let fail = true;
    const seen: string[] = [];
    server.use(http.get('*/api/v1/systems', ({ request }) => {
      const u = new URL(request.url);
      if (u.searchParams.toString()) seen.push(u.search);
      return fail && u.search.includes('Selezione') ? HttpResponse.json({ code: 'internal', message: 'Errore' }, { status: 500 }) : undefined;
    }));
    const { user } = renderApp('/sistemi?q=Selezione', U.giulia);
    const alert = await screen.findByText('Impossibile caricare il registro.');
    expect(screen.queryByText('Il registro è vuoto.')).not.toBeInTheDocument();
    fail = false;
    await user.click(within(alert.closest('[role=alert]') as HTMLElement).getByRole('button'));
    expect(await screen.findByRole('table')).toBeInTheDocument();
    expect(screen.getByRole('searchbox', { name: 'Cerca' })).toHaveValue('Selezione');
    expect(seen.filter((q) => q.includes('Selezione')).length).toBeGreaterThanOrEqual(2);
  });
});

describe('UX-24 · salvataggio visibile, mai finto', () => {
  const saraId = () => [...wizardDb.sessions.values()].find((x) => x.authorId === U.sara)!.id;
  it('se la connessione cade non si dice «salvato»; quando la risposta arriva: «Ultimo salvataggio alle …» e «Salva ed esci»', async () => {
    server.use(http.post('*/api/v1/wizard/sessions/:id/answers', () => HttpResponse.error()));
    const { user } = renderApp(`/wizard/${saraId()}`, U.sara);
    const form = await screen.findByRole('form', { name: /Il risultato riguarda persone/ });
    await user.click(within(form).getByRole('checkbox', { name: 'non so' }));
    await user.click(within(form).getByRole('button', { name: 'Avanti' }));
    expect(await screen.findByText('Ultima modifica non salvata: controlla la connessione e riprova.')).toBeInTheDocument();
    expect(screen.queryByText(/^Ultimo salvataggio alle/)).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Salva ed esci' })).not.toBeInTheDocument();
    // la rete torna: stessa risposta, ora arriva
    server.resetHandlers();
    await user.click(within(form).getByRole('button', { name: 'Avanti' }));
    expect(await screen.findByText(/^Ultimo salvataggio alle \d{1,2}:\d{2}/)).toBeInTheDocument();
    expect(screen.queryByText('Ultima modifica non salvata: controlla la connessione e riprova.')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Salva ed esci' })).toHaveAttribute('href', '/wizard');
  });
});

describe('UX-20 · il percorso arriva all’oggetto aperto (aspetto viola)', () => {
  it('«Controllo › Sorveglianza umana › {punto}» nella barra in alto', async () => {
    setTheme('viola');
    renderApp(`/sorveglianza/punti/${PT.cv01}`, U.giulia);
    await screen.findByRole('heading', { level: 1, name: 'Scarto automatico dei candidati' });
    const path = screen.getByRole('navigation', { name: 'Dove sei' });
    await waitFor(() => expect(path).toHaveTextContent(/Controllo\s*›\s*Sorveglianza umana\s*›\s*Scarto automatico dei candidati/));
    expect(path.querySelector('[aria-current=location]')).toHaveTextContent('Scarto automatico dei candidati');
  });
});

describe('UX-30 · tastiera: il menu del telefono si chiude con Esc', () => {
  it('Esc richiude il menu e il fuoco torna su «Menu»', async () => {
    const { user } = renderApp('/attivita', U.giulia);
    const toggle = await screen.findByRole('button', { name: 'Menu' });
    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await user.keyboard('{Escape}');
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(document.activeElement).toBe(toggle);
  });
});
