import { describe, expect, it } from 'vitest';
import { screen, within } from '@testing-library/react';
import { renderApp } from '../../test/render';
import { U } from '../../mocks/data';
import { incDb } from '../../mocks/incidents';

/** L'azione del censimento (delibera del board): un rinvio approvato da Franco, chiesto da Laura. */
function census() {
  return [...incDb.actions.values()].find((a) => a.title.startsWith('Completare il censimento'))!;
}

async function openHistory() {
  const summary = await screen.findByText(/^Rinvii:/, { selector: 'summary' });
  summary.click();
  return summary.closest('details')!;
}

describe('Storia dei rinvii', () => {
  it('piegata sotto il dettaglio: quante volte, chi, perché, chi ha approvato', async () => {
    renderApp(`/azioni/${census().id}`, U.laura);
    const box = await openHistory();
    expect(box.querySelector('summary')!.textContent).toBe('Rinvii: uno approvato');
    const row = within(box).getByRole('listitem');
    expect(row).toHaveTextContent(/Dal .*30 nov.* al .*31 gen.*chiesto da Laura Conti · approvato da Franco Serra il/);
    expect(row).toHaveTextContent('Perché: «Due funzioni di staff hanno chiesto più tempo per la ricognizione»');
    expect(box).not.toHaveTextContent(/riesame/);
  });

  it('dopo due rinvii spiega che il prossimo apre un riesame e chi lo decide; avvisa se l’ultimo è decaduto', async () => {
    const a = census();
    a.postponements = 2;
    a.postponementsHistory.push(
      { fromDate: '2027-01-31', toDate: '2027-02-28', rationale: 'Manca ancora una funzione di staff', requestedBy: U.laura, approvedBy: U.franco, approvedAt: '2027-01-20T10:00:00.000Z', status: 'approved', taskId: 't-2' },
      { fromDate: '2027-02-28', toDate: '2027-03-31', rationale: 'Serve un altro mese per chiudere', requestedBy: U.laura, approvedBy: null, approvedAt: null, status: 'lapsed', taskId: 't-3' },
    );
    renderApp(`/azioni/${a.id}`, U.laura);
    const box = await openHistory();
    expect(box.querySelector('summary')!.textContent).toBe('Rinvii: 2 approvati su 3 chiesti');
    expect(box).toHaveTextContent('Ha già avuto 2 rinvii: un altro non si approva come gli altri, apre un riesame. Lo decide il CAIO, se non ha legami con l’azione (altrimenti il vertice)');
    expect(box).toHaveTextContent('L’ultimo rinvio non è stato deciso perché non c’era nessuno che potesse deciderlo: resta la scadenza attuale.');
    expect(within(box).getAllByRole('listitem')[2]).toHaveTextContent('decaduto: nessuno poteva deciderlo');
  });
});
