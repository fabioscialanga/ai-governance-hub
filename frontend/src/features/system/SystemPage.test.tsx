import { describe, expect, it, vi } from 'vitest';
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import { db, SYS, U } from '../../mocks/data';
import { renderApp } from '../../test/render';

/**
 * Il FormData di jsdom non passa attraverso il fetch di Node usato nei test (errore di lunghezza
 * del corpo). Solo nei test si serializza il multipart a mano: il codice dell'app e l'handler MSW
 * restano quelli reali (il server mock riceve un vero multipart e calcola l'hash).
 */
function sendMultipartAsText() {
  const realFetch = globalThis.fetch;
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    if (!(init?.body instanceof FormData)) return realFetch(input, init);
    const boundary = '----agh-test-boundary';
    let body = '';
    for (const [name, value] of init.body.entries()) {
      body += `--${boundary}\r\nContent-Disposition: form-data; name="${name}"`;
      body +=
        typeof value === 'string'
          ? `\r\n\r\n${value}\r\n`
          : `; filename="${value.name}"\r\nContent-Type: ${value.type || 'application/octet-stream'}\r\n\r\n${await value.text()}\r\n`;
    }
    body += `--${boundary}--\r\n`;
    const headers = new Headers(init.headers);
    headers.set('Content-Type', `multipart/form-data; boundary=${boundary}`);
    return realFetch(input, { ...init, body, headers });
  });
}

const header = () => screen.findByRole('region', { name: 'Situazione e prossimo passo' });

/**
 * Testo visibile a schermo senza aprire nulla: si tolgono i contenuti delle righe apribili (<details>),
 * tranne la loro etichetta. Il gergo e i rimandi di legge possono stare solo lì dentro.
 */
function visibleText(root: HTMLElement = document.body): string {
  const clone = root.cloneNode(true) as HTMLElement;
  clone.querySelectorAll('details').forEach((d) => {
    [...d.childNodes].forEach((n) => {
      if (!(n instanceof HTMLElement && n.tagName === 'SUMMARY')) n.parentNode?.removeChild(n);
    });
  });
  // fuori controllo di questa pagina: il menu laterale e il testo della bozza del Navigator (scritto dal server)
  clone.querySelectorAll('[role="status"], .sr-only, nav[aria-label="Navigazione principale"], .sidebar, .proposal').forEach((n) => n.remove());
  return clone.textContent ?? '';
}
const JARGON = [/Allegato (I|III)\b/, /\bart\. ?\d/i, /punto \d+[a-z]\b/i, /\bdeployer\b/i, /catalogo \d{4}\.\d+/, /regole v\d/, /\bowner\b/i, /\bevidenz[ae]\b/i];
function expectPlain(text: string) {
  for (const re of JARGON) expect(text, `gergo a schermo: ${re}`).not.toMatch(re);
  expect(text, '«Tocca a te» senza azione').not.toMatch(/Tocca a te(?![: ])/);
}

describe('Scheda impiego · in cima: che cos’è, a che punto è, chi deve fare che cosa', () => {
  it('tocca a te (CAIO): una frase con il verbo, un solo pulsante principale, e che cosa fa intanto l’altro', async () => {
    renderApp(`/sistemi/${SYS.analisi}`);
    const box = await header();
    expect(within(box).getByRole('heading', { level: 1, name: 'Analisi Documenti' })).toBeInTheDocument();
    expect(await within(box).findByText(/^Tocca a te: accettare il rischio residuo di Analisi Documenti (entro il|\(scaduta il) 4 dic 2026/, {}, { timeout: 4000 })).toBeInTheDocument();
    expect(await within(box).findByText(/Intanto Marco Rinaldi deve caricare la DPIA aggiornata/, {}, { timeout: 4000 })).toBeInTheDocument();
    expect(within(box).getByText('In esercizio')).toBeInTheDocument();
    const primary = within(box).getAllByRole('link').filter((a) => a.classList.contains('btn--primary'));
    expect(primary).toHaveLength(1);
    expect(primary[0]).toHaveAccessibleName('Apri la decisione');
    expect(primary[0]).toHaveAttribute('href', '/attivita/40000000-0000-4000-8000-000000000001');
  });

  it('fatti ignoti: il responsabile risponde dalla testata, salva con motivazione e vede che cosa cambia', async () => {
    const { user } = renderApp(`/sistemi/${SYS.smarthub}`);
    const box = await header();
    expect(await within(box).findByText('Tocca a te: rispondere a una domanda sull’impiego')).toBeInTheDocument();
    expect(box).toHaveTextContent('La prima verifica privacy dice che il trattamento può essere ad alto rischio per le persone?');
    expect(box).toHaveTextContent('Chi lo sa di solito: il DPO.');
    await user.click(within(box).getByRole('button', { name: 'Rispondi alle domande' }));
    const dialog = screen.getByRole('dialog', { name: 'Domande sull’impiego' });
    const q = within(dialog).getByRole('group', { name: /prima verifica privacy/ });
    await user.click(within(q).getByRole('radio', { name: 'Sì' }));
    await user.click(within(dialog).getByRole('button', { name: 'Continua (1)' }));
    const why = screen.getByRole('dialog', { name: 'Perché cambiano queste risposte' });
    await user.type(within(why).getByLabelText(/Motivazione/), 'Screening DPIA completato dal DPO.');
    await user.click(within(why).getByRole('button', { name: 'Salva le risposte' }));
    const done = await screen.findByRole('dialog', { name: 'Risposte salvate' });
    expect(await within(done).findByText(/GDPR art\. 35 — /)).toBeInTheDocument();
    const fact = db.systems.get(SYS.smarthub)!.card.profile.facts.find((f: { key: string }) => f.key === 'system.dpiaScreeningHighRisk');
    expect(fact.value).toBe(true);
  });

  it('tocca a un altro: dice a chi, che cosa ed entro quando, e che cosa puoi fare intanto (niente); nessun pulsante', async () => {
    renderApp(`/sistemi/${SYS.smarthub}`, U.rinaldi);
    const box = await header();
    expect(await within(box).findByText(/^Tocca a Franco Serra: capire se serve la valutazione d’impatto privacy \(DPIA\) entro il 15 dic 2026$/)).toBeInTheDocument();
    expect(within(box).getByText(/niente da fare per te/).closest('p')).toHaveTextContent(/^Intanto: niente da fare per te/);
    expect(box).toHaveTextContent(/potrà passare a «Pareri»/);
    expect(within(box).queryByRole('button')).not.toBeInTheDocument();
    // l'unico collegamento è il percorso (briciole di pane)
    expect(within(box).getAllByRole('link').map((a) => a.textContent)).toEqual(['Impieghi AI']);
  });

  it('niente in sospeso: «Tutto in regola», con la prossima scadenza, senza pulsante', async () => {
    renderApp(`/sistemi/${SYS.sistema001}`);
    const box = await header();
    expect(await within(box).findByText('Tutto in regola: niente da fare adesso')).toBeInTheDocument();
    expect(box).toHaveTextContent(/Prossima scadenza|Nessuna scadenza in vista/);
    // in testa solo comandi discreti: il nome breve («Sistema 001» dice poco) e il cambio del responsabile
    expect(within(box).queryAllByRole('button').map((b) => b.textContent)).toEqual(['Dai un nome più chiaro', 'Affida a un’altra persona']);
  });
});

describe('Scheda impiego · riepilogo, «che cosa manca» e schede', () => {
  it('il riepilogo è la pagina di atterraggio: rischio in parole semplici, che cosa manca, scadenze, presidi', async () => {
    renderApp(`/sistemi/${SYS.analisi}`);
    expect(await screen.findByRole('tab', { name: 'Riepilogo', selected: true })).toBeInTheDocument();
    const panel = screen.getByRole('tabpanel');
    expect(within(panel).getByRole('heading', { name: 'Quanto è rischioso' })).toBeInTheDocument();
    await waitFor(() => expect(panel).toHaveTextContent('Per la legge: rischio minimo'));
    expect(panel).toHaveTextContent('Per l’organizzazione: rischio alto');
    expect(panel).toHaveTextContent('Il nostro ruolo: utilizzatore');
    // la differenza tra i due rischi è dentro «Perché conta», ripiegata
    const why = within(panel).getAllByText('Perché conta')[0].closest('details')!;
    expect(why).not.toHaveAttribute('open');
    expect(why).toHaveTextContent('Sono indipendenti');
    expect(within(panel).getByRole('heading', { name: 'Che cosa manca' })).toBeInTheDocument();
    expect(await within(panel).findByRole('button', { name: /^Vedi che cosa manca \(\d+\)$/ })).toBeInTheDocument();
    expect(within(panel).getByRole('heading', { name: 'Scadenze vicine' })).toBeInTheDocument();
    expect(within(panel).getByRole('heading', { name: 'Presidi collegati' })).toBeInTheDocument();
  });

  it('«che cosa manca»: una riga per cosa da fare, con chi la fa e il pulsante sulla riga; la stessa domanda una volta sola', async () => {
    sendMultipartAsText();
    const { user } = renderApp(`/sistemi/${SYS.smarthub}`);
    await user.click(await screen.findByRole('tab', { name: 'Che cosa manca' }));
    const list = await screen.findByRole('list', { name: 'Che cosa manca' });
    const rows = within(list).getAllByRole('listitem');
    // prima le cose che toccano a chi guarda
    expect(rows[0]).toHaveTextContent('Tocca a te');
    const ask = rows.find((r) => /La prima verifica privacy dice/.test(r.textContent ?? ''))!;
    expect(within(ask).getByRole('button', { name: /Rispondi/ })).toBeInTheDocument();
    expect(ask).toHaveTextContent(/chiedi a: il DPO/);
    expect(rows.filter((r) => /La prima verifica privacy dice/.test(r.textContent ?? ''))).toHaveLength(1);
    // il riferimento di legge solo dentro «Perché conta»
    const why = within(ask).getByText('Perché conta').closest('details')!;
    expect(why).toHaveTextContent(/GDPR art\. 35 — da verificare con un legale/);
    // il documento mancante si carica dalla riga
    await user.click(within(list).getByRole('button', { name: 'Carica il documento per Revisione a campione degli esiti' }));
    const dialog = screen.getByRole('dialog', { name: 'Carica un documento' });
    await user.type(within(dialog).getByLabelText(/Titolo/), 'Registro interventi novembre');
    await user.upload(within(dialog).getByLabelText(/^File/), new File(['registro'], 'registro.txt', { type: 'text/plain' }));
    await user.click(within(dialog).getByRole('button', { name: 'Carica il documento' }));
    const done = await screen.findByRole('dialog', { name: 'Documento caricato' });
    expect(within(done).getByText(/caricato, da verificare/)).toBeInTheDocument();
    expect(within(done).getByText('registro degli interventi di sorveglianza')).toBeInTheDocument(); // tipo EVT-… leggibile
    // l'impronta del file sta nei «Dettagli tecnici», non nella vista normale
    expect(within(done).getByText('Dettagli tecnici').closest('details')).toHaveTextContent(/[0-9a-f]{64}/);
    await user.click(within(done).getByRole('button', { name: 'Chiudi' }));
    // dopo il caricamento la riga diventa «aspetta l'approvazione»
    expect((await screen.findAllByText(/Il documento «Registro interventi novembre» aspetta l’approvazione/)).length).toBeGreaterThan(0);
  });

  it('quando tocca a un altro la riga lo dice e non offre di rispondere', async () => {
    const { user } = renderApp(`/sistemi/${SYS.smarthub}`, U.rinaldi);
    await user.click(await screen.findByRole('tab', { name: 'Che cosa manca' }));
    const list = await screen.findByRole('list', { name: 'Che cosa manca' });
    const ask = within(list).getAllByRole('listitem').find((r) => /La prima verifica privacy dice/.test(r.textContent ?? ''))!;
    expect(ask).toHaveTextContent(/Risponde Franco Serra \(responsabile dell’impiego\) o Compliance/);
    expect(ask).toHaveTextContent('Tu non devi fare nulla.');
    expect(within(ask).queryByRole('button')).not.toBeInTheDocument();
  });

  it('la griglia completa obbligo → misura → prova → approvazione resta: aperta per Compliance, ripiegata per gli altri', async () => {
    const a = renderApp(`/sistemi/${SYS.smarthub}?sezione=prove`, U.laura);
    const fix = await screen.findByRole('region', { name: /Da sistemare \(1\)/ });
    expect(within(fix).getAllByRole('columnheader').map((h) => h.textContent)).toEqual([
      'Cosa chiede la norma',
      'Come lo garantiamo',
      'La prova',
      'Chi l’ha approvata',
    ]);
    expect(screen.getByRole('region', { name: /Non ancora in vigore \(1\)/ })).toHaveTextContent('vale dal 2 dicembre 2027');
    a.unmount();
    renderApp(`/sistemi/${SYS.smarthub}?sezione=prove`, U.rinaldi);
    const fold = (await screen.findByText(/^Mostra la vista completa/)).closest('details')!;
    expect(fold).not.toHaveAttribute('open');
  });

  it('schede vuote o non pertinenti nascoste; i vecchi indirizzi delle schede funzionano ancora', async () => {
    const a = renderApp(`/sistemi/${SYS.sistema001}`);
    await screen.findByRole('tab', { name: 'Riepilogo' });
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Prove e documenti' })).toBeInTheDocument());
    expect(screen.queryByRole('tab', { name: 'Che cosa manca' })).not.toBeInTheDocument(); // niente da fare
    a.unmount();
    // HR non vede i controlli umani né le verifiche indipendenti
    const b = renderApp(`/sistemi/${SYS.selezioneCv}`, U.davide);
    await screen.findByRole('tab', { name: 'Riepilogo' });
    expect(screen.queryByRole('tab', { name: 'Controlli umani e verifiche' })).not.toBeInTheDocument();
    b.unmount();
    renderApp(`/sistemi/${SYS.selezioneCv}`, U.giulia);
    expect(await screen.findByRole('tab', { name: 'Controlli umani e verifiche' })).toBeInTheDocument();
    cleanup();
    renderApp(`/sistemi/${SYS.smarthub}?sezione=registro`);
    expect(await screen.findByRole('tab', { name: 'Storia', selected: true })).toBeInTheDocument();
  });

  it('niente gergo a schermo fuori dalle righe apribili, per ogni ruolo, e «Tocca a te» sempre con l’azione', async () => {
    for (const u of [U.franco, U.giulia, U.laura, U.roberto, U.elena, U.davide]) {
      for (const id of [SYS.selezioneCv, SYS.smarthub, SYS.analisi]) {
        const r = renderApp(`/sistemi/${id}`, u);
        const box = await header();
        await waitFor(() => expect(box).not.toHaveTextContent('Calcolo del prossimo passo'));
        await screen.findByRole('heading', { name: 'Quanto è rischioso' });
        expectPlain(visibleText(screen.getByRole('main')));
        r.unmount();
      }
    }
  }, 60_000);

  it('la scheda «Che cos’è» mostra le risposte che decidono gli obblighi; le schede si usano da tastiera', async () => {
    const { user } = renderApp(`/sistemi/${SYS.smarthub}`);
    const tab = await screen.findByRole('tab', { name: 'Riepilogo' });
    tab.focus();
    await user.keyboard('{End}');
    expect(screen.getByRole('tab', { name: 'Storia' })).toHaveFocus();
    expect(await screen.findByRole('heading', { name: 'Storia' })).toBeInTheDocument();
    await user.keyboard('{ArrowLeft}');
    expect(screen.getByRole('tab', { name: 'Che cos’è' })).toHaveFocus();
    expect(screen.getByRole('heading', { name: 'Le risposte che decidono gli obblighi' })).toBeInTheDocument();
    expect(screen.getByText('non lo sappiamo ancora')).toBeInTheDocument();
  });

  it('mostra un errore leggibile per un impiego inesistente o di un’altra organizzazione', async () => {
    renderApp(`/sistemi/${SYS.smarthub}`, U.anna);
    expect(await screen.findByText(/^Non trovato: forse è stato tolto/)).toBeInTheDocument();
  });
});
