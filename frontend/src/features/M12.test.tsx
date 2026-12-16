import { beforeEach, describe, expect, it } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import type { UserEvent } from '@testing-library/user-event';
import { MOCK_PASSWORD, MOCK_TOTP, mockAuth, mockAuthState, mockEmail } from '../mocks/auth';
import { U, USERS } from '../mocks/data';
import { renderApp } from '../test/render';
import { findMenuLink, signOutFromMenu } from '../test/menu';
import { ApiError } from '../api/client';
import { rateLimitText, userAdminError, waitingText } from './auth/UserDialogs';
import { afterText } from './auth/RoleProposals';
import { normalizeProposal } from '../api/auth';
import { nudgeErrorText } from '../components/NudgeButton';
import { notificationHref } from '../api/notifications';

const FRANCO = '20000000-0000-4000-8000-000000000108'; // vertice di Beta

/** Accesso vero (non demo): le proposte di nomina si vedono e si confermano solo così. */
async function signIn(user: UserEvent, userId: string) {
  mockAuth.demoMode = false;
  mockAuthState.account(userId)!.mfaEnabled = true;
  await user.type(await screen.findByLabelText('E-mail di lavoro'), mockEmail(userId));
  await user.type(screen.getByLabelText('Password'), MOCK_PASSWORD);
  await user.click(screen.getByRole('button', { name: 'Accedi' }));
  await user.type(await screen.findByLabelText('Codice a 6 cifre'), MOCK_TOTP);
  await screen.findByText(USERS.find((u) => u.id === userId)!.name, { selector: '.user-card__name' });
}

async function proposeNewCaio(user: UserEvent, name: string, email: string) {
  await user.click(await screen.findByRole('button', { name: 'Invita una persona nuova' }));
  const dialog = await screen.findByRole('dialog', { name: 'Invita una persona nuova' });
  await user.type(within(dialog).getByLabelText('Nome e cognome'), name);
  await user.type(within(dialog).getByLabelText('E-mail di lavoro'), email);
  await user.selectOptions(within(dialog).getByLabelText('Ruolo'), 'caio');
  expect(dialog).toHaveTextContent(/la tua sarà una proposta/);
  await user.click(within(dialog).getByRole('button', { name: 'Proponi' }));
}

/** auth-0.1.20: queste prove sono per la doppia conferma accesa (Alfa e Beta); spenta, gli atti valgono subito (M24.test). */
beforeEach(() => {
  mockAuthState.setStrict(true);
  mockAuthState.setStrict(true, '10000000-0000-4000-8000-000000000002');
});

describe('M12 · nomine in due persone (auth-0.1.10)', () => {
  it('Franco propone un CAIO: niente collegamento per chi propone; Roberto (vertice) conferma e riceve il collegamento, una volta sola', async () => {
    const first = renderApp('/utenti');
    await signIn(first.user, U.franco);
    await proposeNewCaio(first.user, 'Irene Galli', 'irene.galli@alfa.example');
    const done = await screen.findByRole('dialog', { name: 'Proposta registrata per Irene Galli' });
    expect(done).toHaveTextContent(/Vale solo quando la conferma Roberto/);
    expect(done).toHaveTextContent(/tu non lo ricevi/);
    // chi propone non vede mai il collegamento
    expect(within(done).queryByRole('textbox')).toBeNull();
    expect(done.textContent).not.toMatch(/password\/imposta/);
    await first.user.click(within(done).getByRole('button', { name: 'Chiudi' }));
    // nell'elenco: in attesa di conferma, con la proposta; per Franco la proposta si può solo ritirare
    expect(await screen.findByText(/^In attesa di conferma/)).toBeInTheDocument();
    const section = screen.getByRole('region', { name: /Proposte da confermare/ });
    expect(await within(section).findByRole('button', { name: /^Ritira:/ })).toBeInTheDocument();
    expect(within(section).queryByRole('button', { name: /^Conferma:/ })).toBeNull();
    expect(document.body.textContent).not.toMatch(/password\/imposta\/inv-/);
    await signOutFromMenu(first.user);

    // Roberto, vertice: vede la proposta in cima e la conferma
    const second = first;
    await signIn(second.user, U.roberto);
    await second.user.click(await findMenuLink('Utenti e accessi'));
    expect(await screen.findByText(/Una proposta di nomina aspetta la tua conferma/)).toBeInTheDocument();
    const mine = screen.getByRole('region', { name: /Proposte da confermare/ });
    expect(mine).toHaveTextContent(/Proposta da Franco Serra il/);
    await second.user.click(await within(mine).findByRole('button', { name: /^Conferma:/ }));
    const confirm = await screen.findByRole('dialog', { name: /^Confermi\?/ });
    expect(confirm).toHaveTextContent(/ricevi tu il collegamento d’invito per Irene Galli: lo vedi una volta sola/);
    await second.user.click(within(confirm).getByRole('button', { name: 'Conferma' }));
    const link = await screen.findByRole('dialog', { name: 'Collegamento d’invito per Irene Galli' });
    expect((within(link).getByLabelText('Collegamento d’invito') as HTMLInputElement).value).toMatch(/\/password\/imposta\/inv-/);
    expect(link).toHaveTextContent(/Lo vedi solo ora/);
    expect(link).toHaveTextContent(/Vale fino al.*si usa una volta sola/);
  });

  it('senza una seconda persona (Beta, con il vertice disattivato: nessun altro amministratore) vale con il periodo di attesa; il collegamento solo dopo 72 ore', async () => {
    mockAuthState.account(FRANCO)!.status = 'disabled';
    const { user } = renderApp('/utenti', U.anna);
    await signIn(user, U.anna);
    await user.click(await screen.findByRole('button', { name: 'Invita una persona nuova' }));
    const dialog = await screen.findByRole('dialog', { name: 'Invita una persona nuova' });
    await user.type(within(dialog).getByLabelText('Nome e cognome'), 'Bruno Neri');
    await user.type(within(dialog).getByLabelText('E-mail di lavoro'), 'bruno.neri@beta.example');
    await user.selectOptions(within(dialog).getByLabelText('Ruolo'), 'compliance');
    await user.click(within(dialog).getByRole('button', { name: 'Proponi' }));
    // auth-0.1.11: il ruolo vale con l'attesa, ma il collegamento non arriva subito a chi propone (link: null)
    const done = await screen.findByRole('dialog', { name: /Bruno Neri/ });
    expect(done).toHaveTextContent(/Periodo di attesa di 72 ore/);
    expect(done).toHaveTextContent(/Il ruolo vale da subito, ma fino al.*Bruno Neri non approva e non prende decisioni che riducono una tutela/);
    expect(done.textContent).not.toMatch(/avrà effetto/);
    expect(within(done).queryByLabelText('Collegamento d’invito')).toBeNull();
    expect(done.textContent).not.toMatch(/password\/imposta/);
    expect(done).toHaveTextContent(/non lo ricevi subito: se nessuno annulla, dal.*lo liberi tu/);
  });

  it('ultimo auditor: il cambio di ruolo dice che cosa resta scoperto e riparte solo con la conferma esplicita', async () => {
    const { user } = renderApp('/utenti');
    await signIn(user, U.franco);
    await user.click(await screen.findByRole('button', { name: 'Cambia il ruolo di Elena Marchi' }));
    const dialog = await screen.findByRole('dialog', { name: 'Cambia il ruolo di Elena Marchi' });
    await user.selectOptions(within(dialog).getByLabelText('Nuovo ruolo'), 'hr');
    expect(dialog).toHaveTextContent(/Serve una seconda persona/);
    await user.type(within(dialog).getByLabelText(/Perché cambia/), 'Passa all’ufficio del personale da gennaio.');
    await user.click(within(dialog).getByRole('button', { name: 'Proponi: HR' }));
    const warn = await within(dialog).findByText(/l’ultimo auditor attivo/);
    expect(warn.closest('.notice')).toHaveTextContent(/nessuna verifica indipendente potrà essere condotta/);
    // senza la spunta non riparte
    await user.click(within(dialog).getByRole('button', { name: 'Proponi: HR' }));
    expect(within(dialog).getByText(/conferma di aver letto che cosa resta scoperto/)).toBeInTheDocument();
    await user.click(within(dialog).getByRole('checkbox', { name: /Ho capito che cosa resta scoperto/ }));
    await user.click(within(dialog).getByRole('button', { name: 'Proponi: HR' }));
    expect(await screen.findByText(/^Proposta registrata: .*Elena Marchi.*Vale solo quando la conferma Roberto/)).toBeInTheDocument();
    expect(USERS.find((u) => u.id === U.elena)!.role).toBe('auditor');
  });

  it('amministrazione degli accessi: è una proposta; chi l’ha fatta la ritira e non cambia niente', async () => {
    const { user } = renderApp('/utenti');
    await signIn(user, U.franco);
    await user.click(await screen.findByRole('button', { name: 'Dai a Laura Conti l’amministrazione degli accessi' }));
    const dialog = await screen.findByRole('dialog', { name: 'Dai a Laura Conti l’amministrazione degli accessi' });
    await user.type(within(dialog).getByLabelText(/Perché/), 'Serve una seconda persona che gestisca gli accessi.');
    await user.click(within(dialog).getByRole('button', { name: 'Proponi' }));
    expect(await screen.findByText(/^Proposta registrata:/)).toBeInTheDocument();
    expect(mockAuthState.account(U.laura)!.roles).not.toContain('admin');
    const section = screen.getByRole('region', { name: /Proposte da confermare/ });
    await user.click(await within(section).findByRole('button', { name: /^Ritira:/ }));
    const d = await screen.findByRole('dialog', { name: /^Ritiri la proposta\?/ });
    await user.click(within(d).getByRole('button', { name: 'Ritira' }));
    expect(await screen.findByText(/^Ritirata: .*Non è cambiato niente\./)).toBeInTheDocument();
    await waitFor(() => expect(within(section).queryByRole('button', { name: /^Ritira:/ })).toBeNull());
    expect(mockAuthState.account(U.laura)!.roles).not.toContain('admin');
  });

  it('troppi inviti: 429 in parole, con quando si potrà riprovare', async () => {
    mockAuth.inviteLimitPerHour = 0;
    const { user } = renderApp('/utenti');
    await signIn(user, U.franco);
    await user.click(await screen.findByRole('button', { name: 'Invita una persona nuova' }));
    const dialog = await screen.findByRole('dialog', { name: 'Invita una persona nuova' });
    await user.type(within(dialog).getByLabelText('Nome e cognome'), 'Ugo Rossi');
    await user.type(within(dialog).getByLabelText('E-mail di lavoro'), 'ugo.rossi@alfa.example');
    await user.selectOptions(within(dialog).getByLabelText('Ruolo'), 'hr');
    await user.click(within(dialog).getByRole('button', { name: 'Crea l’invito' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(/Potrai riprovare entro un’ora; non è cambiato nulla/);
  });

  it('testi: esiti, rifiuto, proposta già decisa o superata, ruolo cambiato, avvisi', () => {
    const tenant = new ApiError(429, 'INVITE_RATE_LIMITED', 'x', { scope: 'tenant', limit: 50, windowHours: 24 });
    expect(rateLimitText(tenant)).toMatch(/50 inviti .* ultime 24 ore.*Potrai riprovare domani/);
    expect(userAdminError(new ApiError(409, 'ROLE_PROPOSAL_PENDING', 'x', {}))).toMatch(/proposta/i);
    expect(userAdminError(new ApiError(409, 'ROLE_PROPOSAL_DECIDED', 'x', {}))).toMatch(/già stata decisa/);
    expect(userAdminError(new ApiError(409, 'ROLE_PROPOSAL_STALE', 'x', {}))).toMatch(/cambiato/);
    expect(userAdminError(new ApiError(409, 'ROLE_CHANGED', 'x', {}))).toMatch(/Il tuo ruolo è cambiato mentre decidevi.*Ricarica/);
    const p = normalizeProposal({ id: 'p', kind: 'create', status: 'pending', userName: 'Irene Galli', proposedByName: 'Franco Serra', summary: 'x' });
    expect(afterText('confirm', p)).toMatch(/ricevi tu il collegamento.*Franco Serra non lo vede/);
    expect(afterText('reject', p)).toMatch(/Non cambia niente e Irene Galli non entra; Franco Serra riceve un avviso/);
    expect(waitingText('Bruno', '2026-12-12T10:00:00.000Z')).toMatch(/^Il ruolo vale da subito, ma fino al.* Bruno non approva/);
    for (const event of ['role.proposed', 'role.appointed', 'role.revoked', 'role.ping_pong', 'role.proposal_rejected'])
      expect(notificationHref({ event, link: null } as never)).toBe('/utenti#proposte');
    expect(notificationHref({ event: 'user.last_of_role_disabled', link: null } as never)).toBe('/utenti');
    // sollecito: la parte verificata non sollecita il lavoro dell'auditor
    expect(nudgeErrorText(new ApiError(403, 'SEGREGATION_OF_DUTIES', 'x', { rule: 'SoD-AUD-11' }))).toMatch(/chi è verificato non mette fretta a chi verifica/);
  });
});
