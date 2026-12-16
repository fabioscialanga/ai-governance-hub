import { describe, expect, it } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import type { UserEvent } from '@testing-library/user-event';
import { MOCK_PASSWORD, MOCK_TOTP, mockAuth, mockAuthState, mockEmail } from '../mocks/auth';
import { U, USERS, userById } from '../mocks/data';
import { renderApp } from '../test/render';
import { findMenuLink, signOutFromMenu } from '../test/menu';
import { ApiError, busyText, errorMessage, setCsrfToken, setDemoUser } from '../api/client';
import {
  changeUserAdmin, changeUserRole, confirmRoleProposal, createUser, decideAccessGovernanceOff, fetchAccessGovernance, setAccessGovernance, fetchRoleProposals, fetchSession, inviteUser, login, logout,
  readActivationCode, resetUserMfa, setUserEnabled, verifyMfa,
} from '../api/auth';
import { activationCodeError } from './auth/PasswordPages';
import { ACCESS_ADMIN_PAGES, isVisible } from '../routes';
import { decideError } from './auth/RoleProposals';
import { EVENT_FALLBACK, notificationHref, type AppNotification } from '../api/notifications';

const ALFA = '10000000-0000-4000-8000-000000000001';

/** Accesso vero dalla pagina di accesso; `mfa: false` per chi entra senza secondo fattore (il vertice non è obbligato). */
async function signIn(user: UserEvent, userId: string, mfa = true) {
  mockAuth.demoMode = false;
  mockAuthState.account(userId)!.mfaEnabled = mfa;
  await user.type(await screen.findByLabelText('E-mail di lavoro'), mockEmail(userId));
  await user.type(screen.getByLabelText('Password'), MOCK_PASSWORD);
  await user.click(screen.getByRole('button', { name: 'Accedi' }));
  if (mfa) await user.type(await screen.findByLabelText('Codice a 6 cifre'), MOCK_TOTP);
  await screen.findByText(USERS.find((u) => u.id === userId)!.name, { selector: '.user-card__name' });
}
/** Accesso vero senza interfaccia (per le prove sulle risposte del server finto). */
async function apiSignIn(userId: string) {
  mockAuth.demoMode = false;
  mockAuthState.account(userId)!.mfaEnabled = true;
  const r = await login(mockEmail(userId), MOCK_PASSWORD);
  if (r.status === 'mfa_required') await verifyMfa(r.challengeId, MOCK_TOTP);
  setCsrfToken((await fetchSession())?.csrfToken ?? null);
}
async function apiSignOut() {
  await logout();
  setCsrfToken(null);
}
async function goUsers(user: UserEvent) {
  await user.click(await findMenuLink('Utenti e accessi'));
  await screen.findByRole('heading', { level: 1, name: 'Utenti e accessi' });
}
const accessSection = () => screen.getByRole('region', { name: 'Doppia conferma (facoltativa)' });

describe('M24 · doppia conferma spenta (predefinita): tutto vale subito', () => {
  it('una Compliance nuova: collegamento subito a chi crea; niente proposte, niente badge di attesa', async () => {
    expect(mockAuthState.strict(ALFA)).toBe(false);
    const { user } = renderApp('/utenti');
    await signIn(user, U.franco);
    await screen.findByRole('heading', { level: 1, name: 'Utenti e accessi' });
    expect(within(await screen.findByRole('region', { name: 'Doppia conferma (facoltativa)' })).getByText('Spenta')).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: /Proposte da confermare/ })).toBeNull();
    expect(screen.queryByText(/In attesa: nessuno può confermare/)).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Invita una persona nuova' }));
    const dialog = await screen.findByRole('dialog', { name: 'Invita una persona nuova' });
    await user.type(within(dialog).getByLabelText('Nome e cognome'), 'Irene Galli');
    await user.type(within(dialog).getByLabelText('E-mail di lavoro'), 'irene.galli@alfa.example');
    await user.selectOptions(within(dialog).getByLabelText('Ruolo'), 'compliance');
    expect(within(dialog).queryByRole('button', { name: 'Proponi' })).toBeNull();
    await user.click(within(dialog).getByRole('button', { name: 'Crea l’invito' }));
    const done = await screen.findByRole('dialog', { name: 'Invito per Irene Galli' });
    expect((within(done).getByLabelText('Collegamento d’invito') as HTMLInputElement).value).toMatch(/\/password\/imposta\//);
    expect(within(done).getByRole('button', { name: 'Copia il collegamento' })).toBeInTheDocument();
    expect(USERS.some((u) => u.name === 'Irene Galli' && u.role === 'compliance')).toBe(true);
  });

  it('ruolo, amministrazione, collegamento, secondo fattore, disattiva e riattiva: subito, senza proposte', async () => {
    await apiSignIn(U.franco);
    const r = await changeUserRole(U.rinaldi, 'compliance', 'Passa alla compliance da gennaio.');
    expect(r).toMatchObject({ status: 'applied', direct: true });
    expect(userById(U.rinaldi)!.role).toBe('compliance');
    const a = await changeUserAdmin(U.laura, true, 'Serve un secondo amministratore degli accessi.');
    expect(a).toMatchObject({ status: 'applied', direct: true });
    const inv = await inviteUser(U.laura, 'reset');
    expect(inv.proposal).toBeNull();
    expect(inv.link).toBeTruthy();
    mockAuthState.account(U.laura)!.mfaEnabled = true;
    expect(await resetUserMfa(U.laura)).toEqual({ status: 'done' });
    expect(await setUserEnabled(U.laura, false)).toEqual({ status: 'done' });
    expect(await setUserEnabled(U.laura, true)).toEqual({ status: 'done' });
    await expect(setUserEnabled(U.franco, true)).rejects.toMatchObject({ code: 'CANNOT_ENABLE_SELF' });
    expect(errorMessage(new ApiError(409, 'CANNOT_ENABLE_SELF', 'x'))).toMatch(/Non puoi riattivare il tuo stesso account/);
  });
});

describe('M24 · interruttore «Doppia conferma (facoltativa)»', () => {
  it('Franco la accende (vale subito), poi propone di spegnerla; Roberto conferma e torna spenta', async () => {
    const { user } = renderApp('/utenti');
    await signIn(user, U.franco);
    await screen.findByRole('heading', { level: 1, name: 'Utenti e accessi' });
    await user.click(await within(await screen.findByRole('region', { name: 'Doppia conferma (facoltativa)' })).findByRole('button', { name: 'Accendi la doppia conferma' }));
    const on = await screen.findByRole('dialog', { name: 'Accendere la doppia conferma?' });
    expect(on).toHaveTextContent(/Vale subito, per tutta l’organizzazione/);
    await user.click(within(on).getByRole('button', { name: 'Accendi' }));
    expect(await screen.findByText(/^Doppia conferma accesa: /)).toBeInTheDocument();
    expect(mockAuthState.strict(ALFA)).toBe(true);
    expect(await within(accessSection()).findByText('Accesa')).toBeInTheDocument();
    // con la doppia conferma accesa torna la sezione delle proposte
    expect(await screen.findByRole('region', { name: /Proposte da confermare/ })).toBeInTheDocument();

    await user.click(within(accessSection()).getByRole('button', { name: 'Proponi di spegnerla' }));
    const off = await screen.findByRole('dialog', { name: 'Proporre di spegnere la doppia conferma?' });
    await user.click(within(off).getByRole('button', { name: 'Proponi lo spegnimento' }));
    expect(await screen.findByText(/^Proposta registrata: spegnere la doppia conferma\./)).toBeInTheDocument();
    expect(mockAuthState.strict(ALFA)).toBe(true);
    expect(await within(accessSection()).findByText('In attesa: spegnere la doppia conferma.')).toBeInTheDocument();
    await signOutFromMenu(user);
    await screen.findByLabelText('E-mail di lavoro');

    await signIn(user, U.roberto);
    await goUsers(user);
    await user.click(await within(accessSection()).findByRole('button', { name: 'Conferma lo spegnimento' }));
    const confirm = await screen.findByRole('dialog', { name: 'Confermi lo spegnimento della doppia conferma?' });
    await user.click(within(confirm).getByRole('button', { name: 'Conferma' }));
    await waitFor(() => expect(mockAuthState.strict(ALFA)).toBe(false));
    expect(await screen.findByText(/^Doppia conferma spenta: /)).toBeInTheDocument();
  });

  it('con l’utente dimostrativo il server risponde 403: si legge il motivo, non un errore generico', async () => {
    mockAuth.demoMode = true;
    setDemoUser(U.franco);
    const err = await fetchAccessGovernance().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).status).toBe(403);
    expect((err as ApiError).message).toMatch(/accesso con e-mail e password/);
  });
});

describe('G3 · proposta di spegnimento: chi l’aveva fatta non c’è più, oppure è scaduta (auth-0.1.22)', () => {
  async function proposeOff() {
    mockAuthState.setStrict(true);
    await apiSignIn(U.franco);
    const r = await setAccessGovernance(false, 'non serve più');
    await apiSignOut();
    return r.proposal!.id;
  }

  it('chi aveva proposto non è più attivo: «Decade», niente pulsanti di conferma, e si dice che cosa fare', async () => {
    await proposeOff();
    mockAuthState.account(U.franco)!.status = 'disabled';
    const { user } = renderApp('/utenti');
    await signIn(user, U.roberto);
    await goUsers(user);
    const box = (await within(accessSection()).findByText('In attesa: spegnere la doppia conferma.')).closest('.access-mode__proposal') as HTMLElement;
    expect(within(box).getByText('Decade')).toBeInTheDocument();
    expect(box).toHaveTextContent('la persona che l’aveva proposta non è più attiva, quindi nessuno può confermarla. Se serve ancora, falla di nuovo.');
    expect(within(box).queryByRole('button', { name: 'Conferma lo spegnimento' })).not.toBeInTheDocument();
    expect(box).not.toHaveTextContent(/Sospesa/);
    expect(mockAuthState.strict(ALFA)).toBe(true);
  });

  it('il campo proposerGone del server toglie canConfirm e canRelease; il tentativo di confermare risponde in parole semplici', async () => {
    const id = await proposeOff();
    mockAuthState.account(U.franco)!.status = 'disabled';
    await apiSignIn(U.roberto);
    const g = await fetchAccessGovernance();
    expect(g.pendingOff).toMatchObject({ proposerGone: true, canConfirm: false, canRelease: false });
    const err = await decideAccessGovernanceOff(id, 'confirm').catch((e: unknown) => e);
    expect(err).toMatchObject({ status: 409, code: 'ROLE_PROPOSER_GONE' });
    expect(decideError(err)).toBe('Chi aveva fatto questa proposta non è più attivo: la proposta è decaduta. Se serve ancora, va rifatta.');
    // dopo il tentativo la proposta è decaduta davvero e se ne può fare un’altra
    expect((await fetchAccessGovernance()).pendingOff).toBeNull();
  });

  it('proposta scaduta: ACCESS_MODE_PROPOSAL_EXPIRED dice che se ne può fare una nuova, e la pagina si aggiorna', async () => {
    const id = await proposeOff();
    mockAuthState.ageOffProposal(id, 15 * 86_400_000);
    const { user } = renderApp('/utenti');
    await signIn(user, U.roberto);
    await goUsers(user);
    await user.click(await within(accessSection()).findByRole('button', { name: 'Conferma lo spegnimento' }));
    const dialog = await screen.findByRole('dialog', { name: 'Confermi lo spegnimento della doppia conferma?' });
    await user.click(within(dialog).getByRole('button', { name: 'Conferma' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('La proposta è scaduta: nessuno l’ha decisa in 14 giorni. Se serve ancora, puoi farne una nuova.');
    expect(mockAuthState.strict(ALFA)).toBe(true);
    await user.click(within(dialog).getByRole('button', { name: 'Annulla' }));
    await waitFor(() => expect(within(accessSection()).queryByText('In attesa: spegnere la doppia conferma.')).not.toBeInTheDocument());
  });
});

describe('M24 · doppia conferma accesa: codice di attivazione e disattivazioni', () => {
  it('Compliance nuova: Roberto conferma e ha il collegamento; Franco legge il codice una volta; la pagina della password lo chiede', async () => {
    mockAuthState.setStrict(true);
    await apiSignIn(U.franco);
    const created = await createUser({ name: 'Irene Galli', email: 'irene.galli@alfa.example', role: 'compliance' });
    expect(created.deliveredTo).toBe('confirmer');
    const proposalId = created.proposal!.id;
    const newId = created.user.id;
    await apiSignOut();
    await apiSignIn(U.roberto);
    const conf = await confirmRoleProposal(proposalId);
    expect(conf.credentialHandover?.link).toBeTruthy();
    await apiSignOut();
    await apiSignIn(U.franco);
    const code = await readActivationCode(proposalId);
    expect(code.code).toMatch(/^[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/);
    expect(code.sentence).toMatch(/Dai questo codice di persona a Irene Galli, non a Roberto Lombardi/);
    await expect(readActivationCode(proposalId)).rejects.toMatchObject({ code: 'ACTIVATION_CODE_ALREADY_SHOWN' });
    await apiSignOut();

    const token = mockAuthState.tokenFor(newId)!;
    const { user } = renderApp(`/password/imposta/${token}`);
    const field = await screen.findByLabelText('Codice di attivazione');
    expect(screen.getByText(/Te lo dà Franco Serra, a parte/)).toBeInTheDocument();
    await user.type(screen.getByLabelText('Nuova password'), 'Una-frase-lunga-di-prova-24');
    await user.type(screen.getByLabelText('Scrivila di nuovo'), 'Una-frase-lunga-di-prova-24');
    await user.click(screen.getByRole('button', { name: 'Salva la password' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Scrivi il codice di attivazione');
    await user.type(field, 'AAAA-BBBB-CCCC');
    await user.click(screen.getByRole('button', { name: 'Salva la password' }));
    expect(await screen.findByText(/Il codice di attivazione non è giusto: ti restano 4 tentativi/)).toBeInTheDocument();
    await user.clear(field);
    await user.type(field, code.code.toLowerCase());
    await user.click(screen.getByRole('button', { name: 'Salva la password' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Password impostata' })).toBeInTheDocument();
  });

  it('i testi degli errori del codice: richiesto, sbagliato con i tentativi, nessun altro', () => {
    expect(activationCodeError(new ApiError(400, 'ACTIVATION_CODE_REQUIRED', 'x'))).toMatch(/Serve anche il codice di attivazione/);
    expect(activationCodeError(new ApiError(400, 'ACTIVATION_CODE_INVALID', 'x', { attemptsLeft: 1 }))).toMatch(/ti resta un tentativo/);
    expect(activationCodeError(new ApiError(400, 'WEAK_PASSWORD', 'x'))).toBeNull();
  });

  it('disattivare chi governa è una richiesta (202): sessioni chiuse subito, conferma una seconda persona', async () => {
    mockAuthState.setStrict(true);
    await apiSignIn(U.franco);
    const r = await setUserEnabled(U.laura, false);
    expect(r.status).toBe('pending_confirmation');
    if (r.status !== 'pending_confirmation') return;
    expect(r.proposal.kind).toBe('disable');
    expect(typeof r.sessionsClosed).toBe('number');
    expect(mockAuthState.account(U.laura)!.status).toBe('active');
  });
});

describe('M24 · piattaforma occupata (503 BUSY_RETRY)', () => {
  it('«riprova fra poco», con i secondi quando il server li dice', () => {
    expect(busyText(new ApiError(503, 'BUSY_RETRY', 'x', { retryAfterSeconds: 5 }))).toMatch(/non ha salvato nulla: riprova fra 5 secondi/);
    expect(errorMessage(new ApiError(503, 'BUSY_RETRY', 'x'))).toMatch(/non ha salvato nulla: riprova fra poco/);
  });
});

describe('M24 · Primi passi', () => {
  it('dice il prossimo passo con il pulsante; il vertice cambia la stima con il motivo', async () => {
    const { user } = renderApp('/primi-passi');
    await signIn(user, U.roberto, false);
    expect(await screen.findByRole('heading', { level: 1, name: 'Primi passi' })).toBeInTheDocument();
    expect(await screen.findByText(/Fatti 4 passi su 5\. Prossimo: Attiva il secondo fattore da «Il mio accesso»\./)).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: 'Attiva il secondo fattore' })[0]).toHaveAttribute('href', '/il-mio-accesso');
    const list = screen.getByRole('region', { name: 'Lista di controllo' });
    expect(within(list).getByText('Prossimo')).toBeInTheDocument();
    expect(within(list).getByText('DPO designato: Laura Conti')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Cambia la stima' }));
    const n = screen.getByLabelText('Impieghi di AI attesi');
    await user.clear(n);
    await user.type(n, '40');
    await user.type(screen.getByLabelText(/Perché cambia/), 'Censimento dei reparti concluso a dicembre.');
    await user.click(screen.getByRole('button', { name: 'Salva la stima' }));
    expect(await screen.findByText(/^Stima aggiornata: da \d+ a 40 impieghi attesi\./)).toBeInTheDocument();
    expect(await screen.findByText('40 impieghi attesi')).toBeInTheDocument();
  });

  it('chi ha solo il ruolo access_admin vede soltanto le sue pagine nel menu', () => {
    const item = (to: string) => ({ to, label: to, icon: 'x' }) as Parameters<typeof isVisible>[0];
    for (const to of ACCESS_ADMIN_PAGES) expect(isVisible(item(to), null, 'access_admin', true)).toBe(true);
    for (const to of ['/', '/sistemi', '/wizard', '/presidi', '/registro']) expect(isVisible(item(to), null, 'access_admin', true)).toBe(false);
  });
});

describe('M24 · «Questo è il tuo indirizzo e-mail?»', () => {
  it('Sì: indirizzo confermato e la domanda sparisce', async () => {
    mockAuthState.setStrict(true);
    mockAuthState.setEmailConfirmed(U.roberto, false);
    const { user } = renderApp('/');
    await signIn(user, U.roberto, false);
    const ask = await screen.findByRole('region', { name: 'Questo è il tuo indirizzo e-mail?' });
    expect(ask).toHaveTextContent(mockEmail(U.roberto));
    await user.click(within(ask).getByRole('button', { name: 'Sì, è il mio' }));
    expect(await screen.findByText('Grazie: indirizzo confermato.')).toBeInTheDocument();
    expect(mockAuthState.emailConfirmed(U.roberto)).toBe(true);
  });

  it('409 EMAIL_NOT_CONFIRMABLE (doppia conferma accesa): un testo solo, senza la domanda e senza pulsanti di conferma', async () => {
    mockAuthState.setStrict(true);
    mockAuthState.setEmailConfirmed(U.roberto, false, false);
    const { user } = renderApp('/');
    await signIn(user, U.roberto, false);
    const ask = await screen.findByRole('region', { name: 'Questo è il tuo indirizzo e-mail?' });
    await user.click(within(ask).getByRole('button', { name: 'Sì, è il mio' }));
    const info = await screen.findByRole('region', { name: 'Indirizzo e-mail non ancora confermato' });
    expect(info).toHaveTextContent(/le tue credenziali le conosceva anche un’altra persona/);
    expect(screen.queryByText('Questo è il tuo indirizzo e-mail?')).toBeNull();
    expect(within(info).queryByRole('button', { name: 'Sì, è il mio' })).toBeNull();
    expect(mockAuthState.emailConfirmed(U.roberto)).toBe(false);
  });

  it('doppia conferma spenta: nessun riquadro in cima; una riga informativa in «Il mio accesso»', async () => {
    mockAuthState.setStrict(false);
    mockAuthState.setEmailConfirmed(U.roberto, false);
    const { user } = renderApp('/il-mio-accesso');
    await signIn(user, U.roberto, false);
    expect(await screen.findByText(/Indirizzo non ancora confermato\. Serve solo se accendi la doppia conferma/)).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Questo è il tuo indirizzo e-mail?' })).toBeNull();
  });
});

describe('M25 · proposte sospese, avvisi a Compliance e auditor, codice nella proposta (auth-0.1.21)', () => {
  it('chi ha proposto ha una richiesta di disattivazione in attesa: «Sospesa», conferma spenta, 409 in parole', async () => {
    mockAuthState.setStrict(true);
    await apiSignIn(U.franco);
    const created = await createUser({ name: 'Irene Galli', email: 'irene.galli@alfa.example', role: 'compliance' });
    const pid = created.proposal!.id;
    await apiSignOut();
    // Laura amministra anche gli accessi e chiede di disattivare Franco (con la doppia conferma accesa è una richiesta)
    mockAuthState.account(U.laura)!.roles.push('admin');
    await apiSignIn(U.laura);
    expect((await setUserEnabled(U.franco, false)).status).toBe('pending_confirmation');
    await apiSignOut();
    await apiSignIn(U.roberto);
    const p = (await fetchRoleProposals()).find((x) => x.id === pid)!;
    expect(p).toMatchObject({ suspended: true, canConfirm: false });
    const err = await confirmRoleProposal(pid).catch((e: unknown) => e);
    expect(err).toMatchObject({ status: 409, code: 'ROLE_PROPOSER_DISABLE_PENDING' });
    expect(decideError(err)).toMatch(/^Non si può confermare adesso: per chi ha fatto questa proposta c’è una richiesta di disattivazione in attesa/);
    await apiSignOut();

    const { user } = renderApp('/utenti');
    await signIn(user, U.roberto);
    const section = await screen.findByRole('region', { name: /Proposte da confermare/ });
    const row = (await within(section).findByText(/aggiungere Irene Galli/i)).closest('li')!;
    expect(within(row).getByText('Sospesa')).toBeInTheDocument();
    expect(row).toHaveTextContent(/Sospesa: per chi l’ha proposta c’è una richiesta di disattivazione in attesa/);
    expect(within(row).getByRole('button', { name: /^Conferma \(sospesa\):/ })).toBeDisabled();
  });

  it('avviso user.governance_disabled: testo di riserva; a «Utenti e accessi» solo per chi la vede', () => {
    const n = { id: 'n1', event: 'user.governance_disabled', title: 'x', body: null, link: null, urgent: true, readAt: null, createdAt: '2026-12-14T09:00:00.000Z' } as unknown as AppNotification;
    expect(EVENT_FALLBACK['user.governance_disabled'].title).toBe('È stata disattivata una persona che governa o amministra gli accessi');
    expect(notificationHref(n)).toBe('/utenti');
    expect(notificationHref(n, true)).toBe('/utenti');
    // Compliance e auditor (giro 30) ricevono l'avviso ma la pagina non la vedono: nessun collegamento
    expect(notificationHref(n, false)).toBeNull();
    expect(notificationHref({ ...n, event: 'role.appointed' } as AppNotification, false)).toBeNull();
    expect(notificationHref({ ...n, event: 'task.returned' } as AppNotification, false)).toBe('/attivita');
  });

  it('proposta per una persona nuova con ruolo di governo: il codice di attivazione lo leggi tu e lo consegni per un altro canale', async () => {
    mockAuthState.setStrict(true);
    const { user } = renderApp('/utenti');
    await signIn(user, U.franco);
    await user.click(await screen.findByRole('button', { name: 'Invita una persona nuova' }));
    const dialog = await screen.findByRole('dialog', { name: 'Invita una persona nuova' });
    await user.type(within(dialog).getByLabelText('Nome e cognome'), 'Irene Galli');
    await user.type(within(dialog).getByLabelText('E-mail di lavoro'), 'irene.galli@alfa.example');
    await user.selectOptions(within(dialog).getByLabelText('Ruolo'), 'compliance');
    await user.click(within(dialog).getByRole('button', { name: 'Proponi' }));
    const done = await screen.findByRole('dialog', { name: 'Proposta registrata per Irene Galli' });
    expect(done).toHaveTextContent(/Il codice di attivazione invece lo leggi tu, una volta sola, in «Proposte da confermare», e lo consegni a Irene Galli per un canale diverso dal collegamento/);
  });
});
