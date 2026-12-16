import { describe, expect, it } from 'vitest';
import { screen, within } from '@testing-library/react';
import { renderApp } from '../../test/render';
import { findMenuLink, fullMenu } from '../../test/menu';
import { findNextStep } from '../../test/plainWords';
import { U } from '../../mocks/data';
import { SCH_ID, store } from '../../mocks/people';
import { apiRequest, setDemoUser } from '../../api/client';

async function as<T>(userId: string, path: string, method = 'GET', body?: unknown): Promise<T> {
  setDemoUser(userId);
  try {
    return await apiRequest<T>(path, { method, body });
  } finally {
    setDemoUser(null);
  }
}
/** Persona nuova (con identità chiarita come «non è un utente», salvo `declare: false`). */
async function newPerson(name: string, declare = true) {
  const roles = await as<{ id: string; isOversight: boolean }[]>(U.davide, '/people/role-profiles');
  const pr = await as<{ id: string; personId: string }>(U.davide, '/people/person-roles', 'POST', { newPerson: { displayName: name, employmentType: 'employee' }, roleProfileId: roles.find((r) => r.isOversight)!.id, systemId: '30000000-0000-4000-8000-000000000011', basis: 'oversight', rationale: 'Sorvegliante assegnato a Selezione CV.' });
  if (declare) await as(U.davide, `/people/persons/${pr.personId}/link-user`, 'POST', { userId: null, rationale: 'Collaboratore esterno senza accesso.' });
  return pr;
}
async function activateScheda() {
  await as(U.davide, `/worker-data-collections/${SCH_ID}`, 'PATCH', { noticeGivenOn: '2026-11-15' });
  await as(U.davide, `/worker-data-collections/${SCH_ID}/sign`, 'POST', { as: 'hr' });
  await as(U.laura, `/worker-data-collections/${SCH_ID}/sign`, 'POST', { as: 'dpo' });
}

describe('Persone e competenze', () => {
  it('menu solo a presidio attivo: Alfa vede le voci, Beta no', async () => {
    const first = renderApp('/', U.franco);
    expect(await findMenuLink('Persone e competenze')).toHaveAttribute('href', '/persone');
    expect(await findMenuLink('Le mie qualificazioni')).toBeInTheDocument();
    first.unmount();
    renderApp('/', U.anna);
    expect(within(await fullMenu()).queryByRole('link', { name: 'Persone e competenze' })).not.toBeInTheDocument();
  });

  it('senza scheda di rilevazione attiva la pagina dice che cosa manca e porta alla scheda', async () => {
    renderApp('/persone', U.davide);
    expect(await screen.findByText('Tocca a te: completare la scheda di rilevazione — prima serve quella', { selector: '.sh__actor' })).toBeInTheDocument();
    expect(screen.getByText(/Manca: La scheda è in bozza; Indica la data in cui è stata resa l’informativa; Manca la firma di HR; Manca la firma del DPO/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Apri la scheda' })).toHaveAttribute('href', `/persone/scheda/${SCH_ID}`);
    expect(screen.queryByRole('button', { name: 'Aggiungi una persona' })).not.toBeInTheDocument();
  });

  it('scheda: HR completa la data dell’informativa e firma; poi tocca al DPO', async () => {
    const { user } = renderApp(`/persone/scheda/${SCH_ID}`, U.davide);
    expect(await findNextStep('Completa la scheda prima delle firme')).toBeInTheDocument();
    await user.type(screen.getByLabelText('Data in cui è stata resa l’informativa'), '2026-11-15');
    await user.click(screen.getByRole('button', { name: 'Salva i dati della scheda' }));
    await user.click(await screen.findByRole('button', { name: 'Firma come HR' }));
    expect(await findNextStep('In attesa della firma del DPO (Laura Conti)')).toBeInTheDocument();
  });

  it('il DPO firma per secondo e la scheda diventa attiva', async () => {
    await as(U.davide, `/worker-data-collections/${SCH_ID}`, 'PATCH', { noticeGivenOn: '2026-11-15' });
    await as(U.davide, `/worker-data-collections/${SCH_ID}/sign`, 'POST', { as: 'hr' });
    const { user } = renderApp(`/persone/scheda/${SCH_ID}`, U.laura);
    await user.click(await screen.findByRole('button', { name: 'Firma come DPO' }));
    expect(await findNextStep('Scheda attiva: la raccolta è consentita')).toBeInTheDocument();
  });

  it('gruppi sotto soglia: «troppo pochi per essere mostrati», mai zero', async () => {
    await activateScheda();
    renderApp('/persone', U.davide);
    const stats = await screen.findByLabelText('In breve');
    expect(within(stats).getAllByText('Troppo pochi per essere mostrati')).toHaveLength(3);
    expect(within(stats).queryByText(/^0/)).not.toBeInTheDocument();
  });

  it('inserimento: «Chi è questa persona?» è parte dell’aggiunta; poi la riga mostra i quattro passi e un solo pulsante', async () => {
    await activateScheda();
    const { user } = renderApp('/persone', U.davide);
    await user.click(await screen.findByRole('button', { name: 'Aggiungi una persona' }));
    const d = screen.getByRole('dialog', { name: 'Aggiungi una persona' });
    await user.type(within(d).getByLabelText('Nome'), 'Bruno Turni');
    await user.selectOptions(within(d).getByLabelText('Ruolo rispetto ai sistemi AI'), within(d).getAllByRole('option').find((o) => /sorveglianza/i.test(o.textContent ?? ''))!);
    expect(within(d).getByRole('group', { name: 'Chi è questa persona?' })).toBeInTheDocument();
    await user.click(within(d).getByLabelText(/Non è un utente della piattaforma/));
    await user.type(within(d).getByLabelText('Motivazione (obbligatoria)'), 'Collaboratore esterno senza accesso alla piattaforma.');
    await user.click(within(d).getByRole('button', { name: 'Aggiungi' }));
    expect(await screen.findByText(/aggiunta\. Identità chiarita: non è un utente della piattaforma/)).toBeInTheDocument();
    const steps = await screen.findByRole('list', { name: 'A che punto è' });
    expect(within(steps).getByText('Verifica').closest('li')).toHaveAttribute('aria-current', 'step');
    expect(screen.getByRole('button', { name: 'Registra la verifica' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Concedi' })).not.toBeInTheDocument();
  });

  it('senza identità la riga chiede solo di chiarire chi è; un nome diverso diventa una proposta in attesa', async () => {
    await activateScheda();
    await newPerson('Bruno Turni', false);
    const { user } = renderApp('/persone', U.davide);
    expect(await screen.findByText(/Adesso: dire chi è/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Registra la verifica' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Chiarisci chi è' }));
    const d = screen.getByRole('dialog', { name: 'Chiarisci chi è' });
    await user.click(within(d).getByLabelText(/È un utente della piattaforma/));
    await user.selectOptions(within(d).getByLabelText('Quale utente'), within(d).getByRole('option', { name: 'Franco Serra' }));
    await user.type(within(d).getByLabelText('Come l’hai verificato'), 'Stessa matricola in anagrafica.');
    await user.click(within(d).getByRole('button', { name: 'Registra chi è' }));
    await user.click(await within(d).findByRole('button', { name: 'Proponi il collegamento a Franco Serra' }));
    expect(await screen.findByText(/Il nome non corrisponde: il collegamento vale solo dopo che Franco Serra conferma/)).toBeInTheDocument();
    expect(await screen.findByText(/Adesso: l’utente proposto deve confermare/)).toBeInTheDocument();
  });

  it('verifica condotta da un’altra persona: la riga aspetta la sua conferma, niente «Concedi»', async () => {
    await activateScheda();
    await newPerson('Anna Selezionatrice');
    const { user } = renderApp('/persone', U.davide);
    await user.click(await screen.findByRole('button', { name: 'Registra la verifica' }));
    const dialog = screen.getByRole('dialog', { name: 'Registra la verifica' });
    expect(within(dialog).getByLabelText(/Prova scritta/)).toBeDisabled();
    await user.click(within(dialog).getByLabelText(/Prova pratica su casi del sistema/));
    await user.click(within(dialog).getByLabelText('Superata'));
    await user.selectOptions(within(dialog).getByLabelText('Che prova c’è'), 'internal_documented_test');
    await user.type(within(dialog).getByLabelText('Riferimento del documento'), 'Verbale 12/2026');
    await user.selectOptions(within(dialog).getByLabelText('Chi ha condotto la verifica'), U.laura);
    await user.click(within(dialog).getByRole('button', { name: 'Registra la verifica' }));
    expect(await screen.findByText(/Ora Laura Conti deve confermare di averla condotta/)).toBeInTheDocument();
    expect(await screen.findByText(/Adesso: chi ha condotto la verifica \(o un testimone\) deve confermarla/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Concedi' })).not.toBeInTheDocument();
  });

  it('chi ha condotto la verifica la conferma; poi «Concedi» e la decide un’altra persona', async () => {
    await activateScheda();
    const pr = await newPerson('Bruno Turni');
    const a = await as<{ confirmationTaskId: string; confirmationKind: string }>(U.davide, `/people/person-roles/${pr.id}/assessments`, 'POST', { method: 'practical', assessedOn: '2026-11-30', passed: true, evidenceKind: 'internal_documented_test', assessorUserId: U.laura, documentReference: 'Verbale 13/2026' });
    expect(a.confirmationKind).toBe('assessor');
    const first = renderApp(`/attivita/${a.confirmationTaskId}`, U.laura);
    await first.user.click(await screen.findByRole('button', { name: 'Sì, l’ho condotta io' }));
    const dialog = screen.getByRole('dialog', { name: 'Sì, l’ho condotta io' });
    await first.user.type(within(dialog).getByLabelText(/Motivazione/), 'Ho condotto io la prova pratica.');
    await first.user.click(within(dialog).getByRole('button', { name: 'Sì, l’ho condotta io e registra' }));
    expect(await screen.findByText(/Decisione registrata: Sì, l’ho condotta io/)).toBeInTheDocument();
    first.unmount();
    const { user } = renderApp('/persone', U.davide);
    await user.click(await screen.findByRole('button', { name: 'Concedi' }));
    const grant = screen.getByRole('dialog', { name: 'Concedere la qualificazione' });
    expect(await within(grant).findByText(/La concessione la decide Franco Serra/)).toBeInTheDocument();
  });

  it('persona non utente, verifica condotta e registrata dalla stessa persona: serve un testimone', async () => {
    await activateScheda();
    const pr = await newPerson('Bruno Turni');
    const a = await as<{ confirmation: string; confirmationKind: string }>(U.paolo, `/people/person-roles/${pr.id}/assessments`, 'POST', { method: 'practical', assessedOn: '2026-11-30', passed: true, evidenceKind: 'internal_documented_test', assessorUserId: U.paolo, documentReference: 'Verbale 14/2026' });
    expect(a).toMatchObject({ confirmation: 'pending', confirmationKind: 'witness' });
  });

  it('riesame per indipendenza persa: il motivo in chiaro e niente «resta valida»', async () => {
    await activateScheda();
    const pr = await newPerson('Bruno Turni');
    const row = store.rows.find((r) => r.id === pr.id)!;
    row.qualification = { id: 'q1', status: 'under_review', validFrom: '2026-01-01', validUntil: '2027-12-31', reviewTrigger: 'independence_lost' };
    row.state = 'under_review';
    const { user } = renderApp('/persone', U.davide);
    expect(await screen.findByText(/La qualificazione non conta più: chi ha verificato, registrato, confermato o concesso non risulta più indipendente/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Chiudi il riesame' }));
    const d = screen.getByRole('dialog', { name: 'Chiudi il riesame' });
    expect(within(d).queryByLabelText('La qualificazione resta valida')).not.toBeInTheDocument();
    expect(within(d).getByLabelText(/Serve una nuova verifica/)).toBeInTheDocument();
  });

  it('identità sbagliata: HR chiude la persona e la riga lo dice', async () => {
    await activateScheda();
    await newPerson('Bruno Turni');
    const { user } = renderApp('/persone', U.davide);
    await user.click(await screen.findByRole('button', { name: 'Identità sbagliata?' }));
    const d = screen.getByRole('dialog', { name: 'Identità sbagliata: chiudi la persona' });
    await user.type(within(d).getByLabelText(/Motivazione/), 'La matricola era di un’altra persona.');
    await user.click(within(d).getByRole('button', { name: 'Chiudi la persona' }));
    expect(await screen.findByText(/chiusa\. Inseriscila di nuovo con l’identità corretta/)).toBeInTheDocument();
    // mvp3-0.4.1: la persona chiusa si ritrova in fondo, con motivo, chi e passo successivo
    const closed = await screen.findByText('Persone chiuse (1)');
    await user.click(closed);
    expect(screen.getByText(/Chiusa da HR: identità sbagliata · chiusa il .* da Davide Ruggiero/)).toBeInTheDocument();
  });

  it('Le mie qualificazioni: chi non ha ruoli lo legge in chiaro, con la dichiarazione d’uso dei dati', async () => {
    renderApp('/mie-qualificazioni', U.giulia);
    expect(await findNextStep('Non hai ruoli registrati sugli impieghi dell’AI')).toBeInTheDocument();
    expect(screen.getByText(/Non sono usati per valutare il tuo lavoro/)).toBeInTheDocument();
  });
});
