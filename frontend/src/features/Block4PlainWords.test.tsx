import { describe, expect, it } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import { renderApp } from '../test/render';
import { expectPlain, visibleText } from '../test/plainWords';
import { U } from '../mocks/data';
import { INC, incDb } from '../mocks/incidents';
import { ASM, DSP, VEN } from '../mocks/vendors';
import { SCH_ID } from '../mocks/people';
import { PT } from '../mocks/oversight';
import { AU, auDb } from '../mocks/audit';
import { SH } from '../mocks/shadow';

/** Aspetta che la pagina abbia finito di caricare: nessuno scheletro di caricamento e l'intestazione con chi agisce. */
async function settled() {
  await waitFor(() => {
    expect(document.querySelector('.sh__actor')).not.toBeNull();
    expect(document.querySelector('.skeleton')).toBeNull();
    expect(document.querySelector('.sh__actor')!.textContent).not.toMatch(/Sto leggendo/);
  });
  // le query secondarie (conteggi, attività) arrivano poco dopo
  await new Promise((r) => setTimeout(r, 50));
  await waitFor(() => expect(document.querySelector('.skeleton')).toBeNull());
}

const pages: [string, string, string][] = [
  ['Incidenti (CAIO)', '/incidenti', U.franco],
  ['Incidenti (Security)', '/incidenti', U.paolo],
  ['Incidente (responsabile d’impiego)', `/incidenti/${INC.supporto}`, U.laura],
  ['Incidente (CAIO)', `/incidenti/${INC.supporto}`, U.franco],
  ['Azioni (Compliance)', '/azioni', U.laura],
  ['Azioni, tutte (CAIO)', '/azioni?vista=all', U.franco],
  ['Fornitori (Acquisti)', '/fornitori', U.chiara],
  ['Fornitori (CAIO)', '/fornitori', U.franco],
  ['Fornitore (Acquisti)', `/fornitori/${VEN.altavela}`, U.chiara],
  ['Sorveglianza (responsabile d’impiego)', '/sorveglianza', U.giulia],
  ['Sorveglianza (CAIO)', '/sorveglianza', U.franco],
  ['Punto decisionale (CAIO)', `/sorveglianza/punti/${PT.cv01}`, U.franco],
  ['Verifiche (auditor)', '/verifiche', U.elena],
  ['Verifiche (CAIO)', '/verifiche', U.franco],
  ['Verifica (auditor)', `/verifiche/incarichi/${AU.engCv}`, U.elena],
  ['Rilievo (CAIO)', `/verifiche/rilievi/${AU.findingNc}`, U.franco],
  ['Coinvolgimenti (CAIO)', '/verifiche/coinvolgimenti', U.franco],
  ['Coinvolgimenti (Compliance)', '/verifiche/coinvolgimenti', U.laura],
  ['Verifiche (vertice)', '/verifiche', U.roberto],
  ['Relazione al vertice (vertice)', '/board', U.roberto],
  ['Relazione al vertice (CAIO)', '/board', U.franco],
  ['Rischio e conformità (Compliance)', '/rischio', U.laura],
  ['Controlli e prove (Compliance)', '/controlli', U.laura],
  ['Documentazione (responsabile d’impiego)', '/documentazione', U.rinaldi],
  ['Persone e competenze (HR)', '/persone', U.davide],
  ['Shadow AI (CAIO)', '/shadow-ai', U.franco],
  ['Caso shadow AI (CAIO)', `/shadow-ai/casi/${SH.sa1}`, U.franco],
  // Blocco 5: pagine completate con l'intestazione unica
  ['Verifica del fornitore (Acquisti)', `/fornitori/${VEN.altavela}/verifiche/${ASM.smarthub}`, U.chiara],
  ['Rinnovo del contratto (Acquisti)', `/fornitori/${VEN.altavela}/rinnovo`, U.chiara],
  ['Contestazione al fornitore (Acquisti)', `/fornitori/${VEN.altavela}/contestazioni/${DSP.november}`, U.chiara],
  ['Piano delle verifiche (auditor)', `/verifiche/piano/${AU.plan2027}`, U.elena],
  ['Scheda di rilevazione (HR)', `/persone/scheda/${SCH_ID}`, U.davide],
  ['Approvazione non affidata (vertice)', `/sorveglianza/punti/${PT.cv01}/approvazione`, U.roberto],
  ['Presidi attivi (CAIO)', '/presidi', U.franco],
];

describe('Blocco 4: parole semplici a schermo', () => {
  it.each(pages)('%s: niente codici interni, sigle o rimandi di legge fuori da «Perché conta», mai «Tocca a te» da solo', async (_name, path, user) => {
    renderApp(path, user);
    await settled();
    expectPlain(visibleText());
  });
});

describe('Invito nella squadra di una verifica (audit-0.6.0)', () => {
  const invite = () => {
    const e = auDb.engagements.get(AU.engCv)!;
    e.teamIds.push(U.davide);
    e.teamMeta = { ...(e.teamMeta ?? {}), [U.davide]: { acceptance: 'pending', addedBy: U.elena, addedAt: '2026-12-01T09:00:00.000Z' } };
  };

  it('chi è solo invitato vede la vista minima: chi l’ha invitato, che cosa comporta, Accetta/Rifiuta, senza codici', async () => {
    invite();
    renderApp(`/verifiche/incarichi/${AU.engCv}`, U.davide);
    const box = await screen.findByRole('region', { name: 'Il tuo invito nella squadra' });
    expect(box).toHaveTextContent(/Chi ti ha invitato: Elena/);
    expect(box).toHaveTextContent(/Che cosa comporta:/);
    expect(box).toHaveTextContent(/Che cosa succede dopo:/);
    expect(within(box).getByRole('button', { name: 'Accetta l’invito' })).toBeInTheDocument();
    await settled();
    expectPlain(visibleText());
  });

  it('accettando si apre la verifica intera', async () => {
    invite();
    const { user } = renderApp(`/verifiche/incarichi/${AU.engCv}`, U.davide);
    await user.click(await screen.findByRole('button', { name: 'Accetta l’invito' }));
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Il tuo invito nella squadra' })).not.toBeInTheDocument());
    expect(auDb.engagements.get(AU.engCv)!.teamMeta?.[U.davide]?.acceptance).toBe('accepted');
  });
});

describe('«Perché tu no / chi decide» al posto del pulsante che il server rifiuterebbe (SoD-RED-1)', () => {
  it('il responsabile dell’impiego non vede «Revoca la misura»: la pagina dice chi decide', async () => {
    // Laura è responsabile di Supporto Clienti e (qui) anche chi gestisce l'incidente: potrebbe togliere misure, ma non revocarle
    const inc = incDb.incidents.get(INC.supporto)!;
    inc.status = 'actions';
    inc.incidentManagerId = U.laura;
    const { user } = renderApp(`/incidenti/${INC.supporto}`, U.laura);
    await settled();
    const summary = [...document.querySelectorAll('summary')].find((s) => /contenimento|misur/i.test(s.textContent ?? ''));
    if (summary && !(summary.parentElement as HTMLDetailsElement).open) await user.click(summary);
    expect(await screen.findByText(/Revocare la misura non puoi farlo tu, perché sei il responsabile di questo impiego/)).toHaveClass('who-decides');
    expect(screen.queryByRole('button', { name: 'Revoca la misura' })).not.toBeInTheDocument();
  });
});
