import { describe, expect, it } from 'vitest';
import { screen, within } from '@testing-library/react';
import { U } from '../../mocks/data';
import { wizardDb } from '../../mocks/wizard';
import { renderApp } from '../../test/render';
import seed from '../../mocks/fixtures/wizard-seed.json';
import { answerAsksToStop, choiceOf, composeAnswer, examplesText, guideOf, LEGACY_EXAM_GUIDES, type ServerExamQuestion } from './examQuestions';

/** Le domande d'esame come le manda il server (banca 0.3.5), raccolte dai dati del mock: una per codice. */
function serverQuestions(): ServerExamQuestion[] {
  const out = new Map<string, ServerExamQuestion>();
  const walk = (o: unknown) => {
    if (Array.isArray(o)) o.forEach(walk);
    else if (o && typeof o === 'object') {
      const x = o as Record<string, unknown>;
      if (typeof x.code === 'string' && x.code.startsWith('E.q.') && typeof x.text === 'string') out.set(x.code, x as unknown as ServerExamQuestion);
      else Object.values(x).forEach(walk);
    }
  };
  walk(seed);
  return [...out.values()];
}
const g = (code: string) => guideOf(serverQuestions().find((q) => q.code === code) ?? { code, text: code });

const lucaId = () => [...wizardDb.sessions.values()].find((s) => s.authorId === U.luca)!.id;
const saraId = () => [...wizardDb.sessions.values()].find((s) => s.authorId === U.sara)!.id;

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
  clone.querySelectorAll('[role="status"], .sr-only').forEach((n) => n.remove());
  return clone.textContent ?? '';
}

const JARGON = [/punto \d+[a-z]\b/i, /\bart\. ?\d/i, /\b5\(1\)/, /Allegato (I|III)\b/, /\bE\.q\./, /\bG\.people\b/];

function expectPlain(text: string) {
  for (const re of JARGON) expect(text, `gergo a schermo: ${re}`).not.toMatch(re);
  // «Tocca a te» mai da solo: sempre seguito da che cosa fare
  expect(text, '«Tocca a te» senza azione').not.toMatch(/Tocca a te(?!:)/);
}

describe('Esame mirato in parole semplici', () => {
  it('nessun gergo né rimando di legge a schermo fuori dalle righe apribili, e nessun «Tocca a te» senza azione', async () => {
    renderApp(`/wizard/${lucaId()}/esame`, U.marta);
    await screen.findByText(/serve che una persona legga il racconto/);
    expectPlain(visibleText());
    // 0.10.0: la domanda è già quella del server; il riferimento di legge sta solo dentro «Perché conta»
    const credit = screen.getByRole('group', { name: /rate, depositi, cauzioni o limiti di spesa/ });
    const fold = within(credit).getByText('Perché conta').closest('details')!;
    expect(fold).toHaveTextContent(/AI Act, Allegato III, punto 5, lettera b\)/);
    expect(fold).not.toHaveTextContent(/Testo della domanda nel registro/);
  });

  it('ogni domanda: risposta con un clic, «Perché conta» con esempio e riferimento, e che cosa comporta ogni risposta', async () => {
    const { user } = renderApp(`/wizard/${lucaId()}/esame`, U.marta);
    await screen.findByText(/serve che una persona legga il racconto/);
    const manip = screen.getByRole('group', { name: /approfittare della debolezza di qualcuno/ });
    // prima della risposta: che cosa comporta il sì
    expect(manip).toHaveTextContent(/Se sì: È una possibile pratica vietata: il progetto non può partire così/);
    expect(within(manip).getAllByRole('radio').map((r) => r.closest('label')!.textContent)).toEqual(['Sì', 'No', 'Non si capisce dal racconto']);
    // «Perché conta» si apre da tastiera ed è lì il riferimento di legge, con la cautela
    const summary = within(manip).getByText('Perché conta');
    const details = summary.closest('details')!;
    expect(details).not.toHaveAttribute('open');
    summary.focus();
    await user.keyboard('{Enter}');
    expect(details).toHaveTextContent(/Un esempio: .*clienti anziani/);
    expect(details).toHaveTextContent(/Riferimento: AI Act, art. 5, paragrafo 1, lettere a\) .* e b\) .* — da verificare con un legale\./);
    // la conseguenza di ogni risposta
    await user.click(within(manip).getByRole('radio', { name: 'Sì' }));
    expect(within(manip).getByText(/Che cosa comporta:/).parentElement).toHaveTextContent(/possibile pratica vietata: il progetto non può partire così/);
    await user.click(within(manip).getByRole('radio', { name: 'No' }));
    expect(within(manip).getByText(/Che cosa comporta:/).parentElement).toHaveTextContent(/non cambia la proposta/);
    await user.click(within(manip).getByRole('radio', { name: 'Non si capisce dal racconto' }));
    expect(within(manip).getByText(/Che cosa comporta:/).parentElement).toHaveTextContent(/rimanda all’autore la scheda che va chiarita/);
  });

  it('il pulsante di conferma disattivato dice perché, e porta alle domande', async () => {
    const { user } = renderApp(`/wizard/${lucaId()}/esame`, U.marta);
    const confirm = await screen.findByRole('button', { name: 'Conferma la proposta' });
    expect(confirm).toHaveAttribute('aria-disabled', 'true');
    const reason = document.getElementById(confirm.getAttribute('aria-describedby')!.split(' ')[0])!;
    expect(reason).toHaveTextContent('Per confermare rispondi prima alle 3 domande e registra la lettura (passo 2).');
    // il motivo sta accanto al pulsante (stesso contenitore), non in fondo alla pagina
    expect(reason.parentElement).toBe(confirm.parentElement);
    await user.click(confirm);
    expect(screen.getByRole('heading', { name: /Rispondi alle 3 domande/ })).toHaveFocus();
  });

  it('attività d’esame e sessioni del Wizard: niente gergo a schermo e «Tocca a te» sempre con l’azione', async () => {
    const s = wizardDb.sessions.get(lucaId())!;
    const a = renderApp(`/attivita/${s.review!.taskId}`, U.marta);
    await screen.findByRole('link', { name: 'Apri l’esame' });
    expectPlain(visibleText());
    // le domande restano consultabili, ripiegate e in parole semplici
    expect(screen.getByText(/Motivi e domande dell’esame \(\d\)/)).toBeInTheDocument();
    a.unmount();

    const b = renderApp(`/wizard/${saraId()}`, U.sara);
    await screen.findByRole('heading', { level: 2, name: /Il risultato riguarda persone/ });
    expectPlain(visibleText());
    b.unmount();

    renderApp(`/wizard/${lucaId()}`, U.luca);
    expect(await screen.findByText(/Tocca a Compliance \(Marta Gallo\): legge il racconto e decide/)).toBeInTheDocument();
    // tocca a un altro: che cosa può fare intanto chi guarda
    expect(screen.getByText(/niente di obbligatorio\. Ti avvisiamo tra le tue attività quando Compliance decide/)).toBeInTheDocument();
    expectPlain(visibleText());
  });
});

describe('Risposte guidate: che cosa si salva', () => {
  it('le domande del server portano la guida completa: niente testi del frontend', () => {
    const qs = serverQuestions();
    expect(qs.length).toBeGreaterThan(3);
    for (const q of qs) {
      const x = guideOf(q);
      expect(x.fromServer, q.code).toBe(true);
      expect(x.title).toBe(q.text);
      expect(x.ifYes).toBe(q.ifYes);
      expect(x.law).toBe(q.reference ?? '');
      // il riferimento di legge non sta nel testo della domanda
      expect(q.text, q.code).not.toMatch(/\bart\. ?\d|Allegato (I|III)\b|\b5\(1\)/);
    }
  });

  it('riserva dichiarata: una proposta congelata su una banca vecchia (senza guida) usa i testi di riserva', () => {
    const old = guideOf({ code: 'E.q.creditworthiness', text: 'Rate, depositi, cauzioni o limiti di spesa decisi in base alla persona sono una valutazione dell’affidabilità economica? Se sì: punto 5b.' });
    expect(old.fromServer).toBe(false);
    expect(old.title).toBe(LEGACY_EXAM_GUIDES['E.q.creditworthiness'].title);
    expect(guideOf({ code: 'E.q.nuova', text: 'Domanda nuova del server?' }).title).toBe('Domanda nuova del server?');
  });

  it('ogni risposta guidata diventa una frase che il server accetta (almeno 3 parole e 15 caratteri)', () => {
    for (const q of [...serverQuestions(), ...Object.keys(LEGACY_EXAM_GUIDES).map((code) => ({ code, text: code }))]) {
      const x = guideOf(q);
      for (const c of ['yes', 'no', 'unclear'] as const) {
        const a = composeAnswer(x, c, '');
        expect(a.trim().split(/\s+/).length, `${q.code} ${c}`).toBeGreaterThanOrEqual(3);
        expect(a.length, `${q.code} ${c}`).toBeGreaterThanOrEqual(15);
        expect(choiceOf(x, a)).toBe(c);
      }
    }
    expect(composeAnswer(g('E.q.decides'), 'yes', 'chi richiamare per primo')).toBe('Sì: chi richiamare per primo');
  });

  it('«non si capisce» e il sì su un possibile uso vietato chiedono di non confermare; il no di routine no', () => {
    expect(answerAsksToStop(g('E.q.manipulation'), 'yes')).toBe(true);
    expect(answerAsksToStop(g('E.q.manipulation'), 'no')).toBe(false);
    expect(answerAsksToStop(g('E.q.creditworthiness'), 'unclear')).toBe(true);
    // sulle righe unite è il «no» che chiede di rimandare
    expect(answerAsksToStop(g('E.q.merged_lines'), 'no')).toBe(true);
    expect(answerAsksToStop(g('E.q.merged_lines'), 'yes')).toBe(false);
    // «decide qualcosa sulle persone»: dipende dall'area, non basta il sì
    expect(answerAsksToStop(g('E.q.decides'), 'yes')).toBe(false);
  });

  it('gli esempi non suggeriscono la risposta: un caso per ciascuna risposta, mai una conclusione', () => {
    const LEADING = [/quindi/i, /la risposta (è|giusta)/i, /(rispondi|scegli) (sì|no)(?![a-zà-ù])/i, /di sicuro/i, /ovviamente/i, /sicuramente/i];
    for (const q of serverQuestions()) {
      const x = guideOf(q);
      expect(x.examples.yes.length, `${q.code}: manca l’esempio del sì`).toBeGreaterThan(15);
      expect(x.examples.no.length, `${q.code}: manca l’esempio del no`).toBeGreaterThan(15);
      const text = examplesText(x)!;
      for (const re of LEADING) expect(text, `${q.code}: l’esempio orienta la risposta (${re})`).not.toMatch(re);
    }
  });

  it('a schermo l’esempio mostra entrambe le risposte e ricorda che conta il racconto', async () => {
    const { user } = renderApp(`/wizard/${lucaId()}/esame`, U.marta);
    await screen.findByText(/serve che una persona legga il racconto/);
    const decides = screen.getByRole('group', { name: /serve a decidere qualcosa su queste persone/ });
    await user.click(within(decides).getByText('Perché conta'));
    const details = within(decides).getByText('Perché conta').closest('details')!;
    expect(details).toHaveTextContent(/si risponde «Sì» per .*; «No» per .*Conta che cosa dice il racconto che stai leggendo/);
  });
});
