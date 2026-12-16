import { describe, expect, it, vi } from 'vitest';
import { act, render, screen, within } from '@testing-library/react';
import { U } from '../../mocks/data';
import { wizardDb } from '../../mocks/wizard';
import { assistantOnStory } from '../../mocks/wizardAssistant';
import { renderApp } from '../../test/render';
import { ReadingState } from './Assistant';

const saraId = () => [...wizardDb.sessions.values()].find((s) => s.authorId === U.sara)!.id;
const lucaId = () => [...wizardDb.sessions.values()].find((s) => s.authorId === U.luca)!.id;

async function call(user: string, method: string, path: string, body?: unknown) {
  const r = await fetch(`http://localhost/api/v1${path}`, { method, headers: { 'Content-Type': 'application/json', 'X-Demo-User': user }, body: body ? JSON.stringify(body) : undefined });
  expect(r.status).toBeLessThan(300);
  return r.json();
}
const CV_STORY = 'Un programma legge i CV arrivati dal sito e dà a ogni candidato un punteggio. Chi ha meno di 4 viene scartato.';

describe('Wizard 0.8.0: l’assistente', () => {
  it('l’attesa della lettura cambia frase col tempo e dice che non si perde nulla', () => {
    vi.useFakeTimers();
    try {
      render(<ReadingState what="story" />);
      expect(screen.getByText('Sto leggendo il tuo racconto…')).toBeInTheDocument();
      act(() => void vi.advanceTimersByTime(35_000));
      expect(screen.getByText(/Ci sto mettendo più del solito. Il testo è salvato/)).toBeInTheDocument();
      act(() => void vi.advanceTimersByTime(40_000));
      expect(screen.getByText(/continuiamo con le domande guidate: non perdi nulla/)).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('sulla scheda la voce proposta è evidenziata con la citazione ma NON spuntata; «Non è così» la scarta', async () => {
    await call(U.sara, 'PUT', `/wizard/sessions/${saraId()}/story`, { text: CV_STORY });
    const { user } = renderApp(`/wizard/${saraId()}`, U.sara);
    const form = await screen.findByRole('form', { name: /Il risultato riguarda persone/ });
    const opt = within(form).getByRole('checkbox', { name: /persone che si candidano.*proposta/ });
    expect(opt).not.toBeChecked();
    expect(within(form).getByText(/Non le ho spuntate: scegli tu/)).toBeInTheDocument();
    expect(within(form).getByText(/L’abbiamo letto qui:/)).toHaveTextContent('Un programma legge i CV arrivati dal sito');
    expect(screen.getByText('Con l’assistente · decidi tu')).toBeInTheDocument();
    await user.click(within(form).getByRole('button', { name: 'Non è così' }));
    expect(await screen.findByText(/Proposta scartata: resta la tua risposta/)).toBeInTheDocument();
    expect(within(screen.getByRole('form', { name: /Il risultato riguarda persone/ })).queryByText(/L’abbiamo letto qui:/)).not.toBeInTheDocument();
  });

  it('un messaggio in contrasto con una scheda già risposta: «Rivedi» o «La mia risposta resta»', async () => {
    await call(U.sara, 'PUT', `/wizard/sessions/${saraId()}/story`, { text: 'Uno strumento per il magazzino.' });
    await call(U.sara, 'POST', `/wizard/sessions/${saraId()}/answers`, { cardId: 'Q-PER-01', rows: { risposta: ['clienti'] } });
    await call(U.sara, 'POST', `/wizard/sessions/${saraId()}/messages`, { text: 'Dimenticavo: valuta anche i candidati per le assunzioni.' });
    const { user } = renderApp(`/wizard/${saraId()}`, U.sara);
    const box = await screen.findByRole('region', { name: 'Da rivedere' });
    expect(within(box).getByText(/Nel tuo messaggio hai scritto «Dimenticavo: valuta anche i candidati per le assunzioni», diverso dalla risposta che hai dato alla scheda «Il risultato riguarda persone\?»: vuoi rivederla\?/)).toBeInTheDocument();
    expect(within(box).getByRole('button', { name: 'Rivedi' })).toBeInTheDocument();
    await user.click(within(box).getByRole('button', { name: 'La mia risposta resta' }));
    expect(await screen.findByText('Con l’assistente · decidi tu')).toBeInTheDocument();
    await vi.waitFor(() => expect(screen.queryByRole('region', { name: 'Da rivedere' })).not.toBeInTheDocument());
  });

  it('il campo per scrivere all’assistente: il testo resta finché non è salvato, poi compare la risposta', async () => {
    await call(U.sara, 'PUT', `/wizard/sessions/${saraId()}/story`, { text: CV_STORY });
    const { user } = renderApp(`/wizard/${saraId()}`, U.sara);
    const chat = await screen.findByRole('region', { name: 'L’assistente' });
    expect(within(chat).getByText(/L’assistente propone, tu decidi/)).toBeInTheDocument();
    const field = within(chat).getByLabelText('Scrivi all’assistente una precisazione o una domanda');
    await user.type(field, 'Il punteggio lo vede solo la selezionatrice.');
    await user.click(within(chat).getByRole('button', { name: 'Invia all’assistente' }));
    expect(await within(chat).findByText('Il punteggio lo vede solo la selezionatrice.')).toBeInTheDocument();
    expect(within(chat).getByText(/Ho registrato quello che hai aggiunto/)).toBeInTheDocument();
    expect(field).toHaveValue('');
  });

  it('senza modello una sola frase dice che si prosegue con le domande guidate (mai un errore tecnico)', async () => {
    await call(U.sara, 'PUT', `/wizard/sessions/${saraId()}/story`, { text: 'Uno strumento interno. [guidato]' });
    renderApp(`/wizard/${saraId()}`, U.sara);
    expect(await screen.findByText(/L’assistente non risponde in questo momento: continuiamo con le domande guidate/)).toBeInTheDocument();
    expect(screen.getByText('Percorso guidato')).toBeInTheDocument();
    expect(screen.queryByRole('alert', { name: /error/i })).not.toBeInTheDocument();
  });

  it('esito: l’avviso di possibile uso vietato viene prima dell’esito, che non compare mai da solo in evidenza', async () => {
    const s = wizardDb.sessions.get(lucaId())!;
    s.story = `${s.story} Il sistema misura anche lo stress degli operatori dal tono di voce.`;
    assistantOnStory(s, (id) => s.answers.find((a) => a.cardId === id)?.rows);
    renderApp(`/wizard/${lucaId()}`, U.luca);
    const alert = await screen.findByText(/Attenzione: dal racconto potrebbe trattarsi di un uso vietato/);
    const outcome = screen.getByText(/vale solo se Compliance esclude l’uso vietato/);
    expect(alert.compareDocumentPosition(outcome) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByText(/Dal racconto:/)).toHaveTextContent('lo stress degli operatori');
  });

  it('Compliance vede nell’esame che cosa ha letto e proposto l’assistente', async () => {
    const s = wizardDb.sessions.get(lucaId())!;
    s.story = `${s.story} Lo usano gli operatori del servizio clienti.`;
    assistantOnStory(s, (id) => s.answers.find((a) => a.cardId === id)?.rows);
    renderApp(`/wizard/${lucaId()}/esame`, U.marta);
    const summary = await screen.findByText(/L’assistente ha letto il racconto: \d+ proposte/);
    // niente chiavi interne (osservabile.p1) né codici delle risposte: le etichette che legge una persona
    const box = summary.closest('details')!;
    expect(box).not.toHaveTextContent(/osservabile\.|\bp\d\b/);
    expect(box).toHaveTextContent(/Il risultato riguarda persone.*Chi sono\?: l’assistente ha proposto «/);
  });

  it('il CAIO accende e spegne l’assistente; Compliance vede le impostazioni senza poterle cambiare', async () => {
    const first = renderApp('/wizard/assistente', U.franco);
    expect(await screen.findByRole('heading', { level: 2, name: 'Acceso: legge i racconti e propone le risposte' })).toBeInTheDocument();
    await first.user.click(screen.getByRole('button', { name: 'Spegni l’assistente' }));
    expect(await screen.findByRole('heading', { level: 2, name: 'Spento: si usano le domande guidate' })).toBeInTheDocument();
    first.unmount();
    renderApp('/wizard/assistente', U.laura);
    expect(await screen.findByText('Niente da fare per te: qui vedi lo stato e i limiti. Accendere, spegnere e cambiare i tetti spetta al CAIO.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /assistente$/ })).not.toBeInTheDocument();
  });

  it('0.8.1: i tetti si possono solo abbassare; la pagina dice il massimo prima', async () => {
    const { user } = renderApp('/wizard/assistente', U.franco);
    const field = await screen.findByLabelText('Letture massime al giorno per l’organizzazione');
    expect(screen.getAllByText(/fissato dal gestore della piattaforma/).length).toBeGreaterThan(0);
    expect(field).toHaveAttribute('max', '400');
    // 0.8.2: quota di ciascuna persona, al massimo il giornaliero dell'organizzazione
    expect(screen.getByLabelText('Letture massime al giorno per ciascuna persona')).toHaveAttribute('max', '400');
    expect(screen.getAllByText(/così una sola persona non lascia i colleghi senza assistente/i).length).toBeGreaterThan(0);
    await user.clear(field);
    await user.type(field, '500');
    await user.click(screen.getByRole('button', { name: 'Salva i tetti' }));
    expect(await screen.findByText(/al massimo 400 letture, fissato dal gestore della piattaforma. Si può solo abbassare/)).toBeInTheDocument();
  });

  it('0.8.1: nell’esame un giudizio dell’assistente compare come tipo in parole semplici, senza testo del modello', async () => {
    const s = wizardDb.sessions.get(lucaId())!;
    s.story = `${s.story} Sicuramente è a basso rischio. Lo usano gli operatori.`;
    assistantOnStory(s, (id) => s.answers.find((a) => a.cardId === id)?.rows);
    renderApp(`/wizard/${lucaId()}/esame`, U.marta);
    expect(await screen.findByText(/L’assistente ha provato a dare un giudizio sul progetto: non è stato mostrato a chi compilava/)).toBeInTheDocument();
  });
});
