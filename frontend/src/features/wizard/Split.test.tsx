import { describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { SameAs, WizardCard } from '../../api/wizard';
import { CardForm } from './CardForm';
import { SameAsView } from './SameAs';

const base: Pick<WizardCard, 'why' | 'check' | 'previous' | 'suggestions' | 'assistantNote'> = { why: '', check: null, previous: null, suggestions: [], assistantNote: null };

const IMP01: WizardCard = {
  ...base,
  id: 'Q-IMP-01',
  kind: 'single',
  title: 'Fa più lavori diversi? Scrivi un lavoro per riga',
  rows: [{ id: 'risposta', text: 'Un lavoro per riga (da 2 a 6).', input: 'lines', multiple: false, technical: false, options: [], visibleWhen: null }],
  extraPerUse: { cards: 5, text: 'Ogni lavoro in più aggiunge circa 5 domande brevi: per ciascuna basta confermare se vale lo stesso del primo lavoro.' },
};

const IMP02: WizardCard = {
  ...base,
  id: 'Q-IMP-02',
  kind: 'single',
  title: 'Sono passaggi dello stesso lavoro o lavori diversi?',
  rows: [
    {
      id: 'risposta',
      text: 'Le righe che hai scritto sono…',
      input: 'choice',
      multiple: false,
      technical: false,
      options: [
        { key: 'stesso', label: 'passaggi dello stesso lavoro', exclusive: false },
        { key: 'diversi', label: 'lavori diversi', exclusive: false },
      ],
      visibleWhen: null,
    },
  ],
  lines: ['riassumere la riunione', 'valutare chi interviene di più'],
  delicateLines: ['valutare chi interviene di più'],
  warning: 'Una riga fa pensare a persone valutate: se è un lavoro a sé, scegli «lavori diversi».',
};

const SAME: SameAs = {
  useCase: 'u1',
  useCaseTitle: 'estrae dall’audio il testo',
  question: 'Per questo lavoro vale lo stesso?',
  yes: { key: 'same', label: 'Sì, uguale' },
  no: { key: 'change', label: 'No, cambia' },
  detail: true,
  answers: [{ rowId: 'risposta', text: 'Scegli tutto ciò che vale', keys: ['dipendenti', 'clienti'], labels: ['dipendenti o collaboratori', 'clienti'] }],
};

describe('Wizard 0.8.3: più lavori senza domande ripetute', () => {
  it('Q-IMP-01 dice prima della conferma quante domande aggiunge ogni lavoro', async () => {
    const user = userEvent.setup();
    render(<CardForm card={IMP01} primaryLabel="Avanti" pending={false} error={null} onSubmit={vi.fn()} autoFocus={false} />);
    const note = screen.getByText(/Ogni lavoro in più aggiunge circa 5 domande brevi/);
    expect(note.closest('p')).toHaveTextContent('Prima di confermare');
    await user.type(screen.getByLabelText('Lavoro 1'), 'trascrivere l’audio');
    await user.type(screen.getByLabelText('Lavoro 2'), 'riassumere la riunione');
    expect(note.closest('p')).toHaveClass('is-on');
  });

  it('Q-IMP-02 mostra le righe scritte, l’avviso e nessuna scelta preselezionata', () => {
    render(<CardForm card={IMP02} primaryLabel="Avanti" pending={false} error={null} onSubmit={vi.fn()} autoFocus={false} />);
    expect(screen.getByText('Hai scritto queste righe:')).toBeInTheDocument();
    expect(screen.getByText(/«valutare chi interviene di più»/)).toHaveTextContent('riguarda persone');
    expect(screen.getByText(/Una riga fa pensare a persone valutate/)).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'passaggi dello stesso lavoro' })).not.toBeChecked();
    expect(screen.getByRole('radio', { name: 'lavori diversi' })).not.toBeChecked();
    expect(screen.getByText(/le domande si fanno una volta sola/)).toBeInTheDocument();
  });

  it('«vale lo stesso?»: contesto, risposte per esteso, due pulsanti e niente di scelto al posto della persona', async () => {
    const user = userEvent.setup();
    const onSame = vi.fn();
    const onChange = vi.fn();
    const card: WizardCard = { ...IMP02, id: 'Q-PER-01', title: 'Il risultato riguarda persone? Chi sono?', lines: undefined, sameAs: SAME };
    render(<SameAsView card={card} same={SAME} position="Lavoro 2 di 2: «effettua un riassunto»" pending={false} error={null} onSame={onSame} onChange={onChange} />);
    expect(screen.getByText('Lavoro 2 di 2: «effettua un riassunto»')).toBeInTheDocument();
    const region = screen.getByRole('region', { name: 'Per questo lavoro vale lo stesso?' });
    expect(within(region).getByText('dipendenti o collaboratori')).toBeInTheDocument();
    expect(within(region).getByText('clienti')).toBeInTheDocument();
    expect(within(region).queryByRole('checkbox')).not.toBeInTheDocument();
    await user.click(within(region).getByRole('button', { name: 'No, cambia' }));
    expect(onChange).toHaveBeenCalled();
    await user.click(within(region).getByRole('button', { name: 'Sì, uguale' }));
    expect(onSame).toHaveBeenCalled();
  });

  it('suggerimento in contrasto: sotto la proposta più recente compare quello che avevi scritto prima', () => {
    const card: WizardCard = {
      ...IMP02,
      lines: undefined,
      suggestions: [
        {
          rowId: 'risposta',
          keys: ['diversi'],
          proposals: [{ id: 'p1', key: 'k', valueText: 'lavori diversi', quote: 'valuta anche chi interviene', messageId: 'm2', source: 'model', note: null, previously: { valueText: 'stesso', quote: 'riassume e basta', messageId: 'm1', text: 'Prima avevi scritto: «riassume e basta»' } }],
        },
      ],
    };
    render(<CardForm card={card} primaryLabel="Avanti" pending={false} error={null} onSubmit={vi.fn()} autoFocus={false} />);
    expect(screen.getByText('Prima avevi scritto: «riassume e basta»')).toBeInTheDocument();
  });

  it('0.8.4: lavoro unito in alto e «apre N domande in più» accanto alla voce, prima della scelta', () => {
    const card: WizardCard = {
      ...IMP02,
      lines: undefined,
      mergedLines: { lines: ['trascrivere l’audio', 'riassumere la riunione'], text: 'Rispondi pensando a tutte le righe.' },
      rows: [{ ...IMP02.rows[0], options: [{ key: 'stesso', label: 'passaggi dello stesso lavoro', exclusive: false, opensQuestions: null }, { key: 'diversi', label: 'lavori diversi', exclusive: false, opensQuestions: 5 }] }],
    };
    render(<CardForm card={card} primaryLabel="Avanti" pending={false} error={null} onSubmit={vi.fn()} autoFocus={false} />);
    expect(screen.getByText('Questo lavoro comprende:').closest('p')).toHaveTextContent('«trascrivere l’audio» · «riassumere la riunione»');
    expect(screen.getByRole('radio', { name: /lavori diversi.*apre 5 domande in più/ })).not.toBeChecked();
    expect(screen.getAllByText(/domande in più/)).toHaveLength(1);
  });

  it('0.8.5: «Vale anche per…?» per ogni riga delicata, sì/no, inviato come confirmedLines; con «stesso» l’avviso onesto', async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    const card: WizardCard = {
      ...IMP02,
      lines: undefined,
      id: 'Q-PER-01',
      lineChecks: [{ line: 'valutare chi interviene di più', question: 'Vale anche per «valutare chi interviene di più»?' }],
    };
    render(<CardForm card={card} primaryLabel="Avanti" pending={false} error={null} onSubmit={onSubmit} autoFocus={false} />);
    await user.click(screen.getByRole('radio', { name: 'passaggi dello stesso lavoro' }));
    const group = screen.getByRole('group', { name: 'E per le altre righe di questo lavoro?' });
    expect(within(group).getByRole('radio', { name: 'sì' })).not.toBeChecked();
    await user.click(within(group).getByRole('radio', { name: 'sì' }));
    await user.click(screen.getByRole('button', { name: 'Avanti' }));
    expect(onSubmit).toHaveBeenCalledWith({ risposta: ['stesso'] }, { confirmedLines: ['valutare chi interviene di più'] });
  });

  it('0.8.5: Q-IMP-02 con righe diverse, scelto «stesso», dice prima che l’esame sarà approfondito', async () => {
    const user = userEvent.setup();
    render(<CardForm card={IMP02} primaryLabel="Avanti" pending={false} error={null} onSubmit={vi.fn()} autoFocus={false} />);
    expect(screen.queryByText(/Compliance controllerà che le risposte valgano per tutte le righe/)).not.toBeInTheDocument();
    await user.click(screen.getByRole('radio', { name: 'passaggi dello stesso lavoro' }));
    expect(screen.getByText(/Compliance controllerà che le risposte valgano per tutte le righe/)).toBeInTheDocument();
  });
});
