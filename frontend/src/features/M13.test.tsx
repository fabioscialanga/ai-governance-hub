import { beforeEach, describe, expect, it } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import type { UserEvent } from '@testing-library/user-event';
import { MOCK_PASSWORD, MOCK_TOTP, mockAuth, mockAuthState, mockEmail } from '../mocks/auth';
import { SYS, U, USERS } from '../mocks/data';
import { renderApp } from '../test/render';
import { findMenuLink, signOutFromMenu } from '../test/menu';
import { ApiError, ORIGIN_NOTE, segregationText } from '../api/client';
import { confirmRoleProposal } from '../api/auth';
import { decideError, decidedText } from './auth/RoleProposals';
import { notificationHref } from '../api/notifications';

const FRANCO = '20000000-0000-4000-8000-000000000108'; // vertice di Beta
const BETA = USERS.find((u) => u.id === U.anna)!.tenantId;
const H = 3600_000;

/** Accesso vero (non demo); `mfa: false` per chi entra senza secondo fattore (il vertice non è obbligato). */
async function signIn(user: UserEvent, userId: string, mfa = true) {
  mockAuth.demoMode = false;
  mockAuthState.account(userId)!.mfaEnabled = mfa;
  await user.type(await screen.findByLabelText('E-mail di lavoro'), mockEmail(userId));
  await user.type(screen.getByLabelText('Password'), MOCK_PASSWORD);
  await user.click(screen.getByRole('button', { name: 'Accedi' }));
  if (mfa) await user.type(await screen.findByLabelText('Codice a 6 cifre'), MOCK_TOTP);
  await screen.findByText(USERS.find((u) => u.id === userId)!.name, { selector: '.user-card__name' });
}
async function signOut(user: UserEvent) {
  await signOutFromMenu(user);
  await screen.findByLabelText('E-mail di lavoro');
}
async function goUsers(user: UserEvent) {
  await user.click(await findMenuLink('Utenti e accessi'));
  await screen.findByRole('heading', { level: 1, name: 'Utenti e accessi' });
}
const proposals = () => screen.getByRole('region', { name: /Proposte da confermare/ });
/** Beta senza nessuna seconda persona (il vertice spento direttamente nello stato: non conta per la regola dei 90 giorni). */
const betaAlone = () => {
  mockAuthState.account(FRANCO)!.status = 'disabled';
};

/** auth-0.1.20: queste prove sono per la doppia conferma accesa (Alfa e Beta); spenta, gli atti valgono subito (M24.test). */
beforeEach(() => {
  mockAuthState.setStrict(true);
  mockAuthState.setStrict(true, '10000000-0000-4000-8000-000000000002');
});

describe('M13 · credenziali di chi governa (auth-0.1.11)', () => {
  it('azzeramento del secondo fattore di Laura (Compliance): è una richiesta; Roberto, terza persona, la conferma', async () => {
    mockAuthState.account(U.laura)!.mfaEnabled = true;
    const { user } = renderApp('/utenti');
    await signIn(user, U.franco);
    await user.click(await screen.findByRole('button', { name: 'Azzera il secondo fattore di Laura Conti' }));
    const ask = screen.getByRole('dialog', { name: /Azzerare il secondo fattore di Laura Conti/ });
    await user.click(within(ask).getByRole('button', { name: 'Chiedi l’azzeramento' }));
    expect(await screen.findByText(/^Proposta registrata: .*Vale solo quando la conferma Roberto Lombardi; fino ad allora non cambia niente/)).toBeInTheDocument();
    expect(mockAuthState.account(U.laura)!.mfaEnabled).toBe(true);
    await signOut(user);

    await signIn(user, U.roberto);
    await goUsers(user);
    const row = await within(proposals()).findByRole('button', { name: /^Conferma:.*Laura Conti/ });
    await user.click(row);
    const confirm = await screen.findByRole('dialog', { name: /^Confermi\?/ });
    expect(confirm).toHaveTextContent(/Il secondo fattore di Laura Conti si azzera subito e le sue sessioni aperte si chiudono/);
    await user.click(within(confirm).getByRole('button', { name: 'Conferma' }));
    await waitFor(() => expect(mockAuthState.account(U.laura)!.mfaEnabled).toBe(false));
    expect(await screen.findByText(/^Confermata: /)).toBeInTheDocument();
  });

  it('senza seconda persona: attesa di 72 ore; Marta lo vede subito dopo l’accesso e annulla', async () => {
    betaAlone();
    mockAuthState.account(U.marta)!.mfaEnabled = true;
    const { user } = renderApp('/utenti', U.anna);
    await signIn(user, U.anna);
    await user.click(await screen.findByRole('button', { name: 'Azzera il secondo fattore di Marta Gallo' }));
    await user.click(within(screen.getByRole('dialog', { name: /Azzerare il secondo fattore di Marta Gallo/ })).getByRole('button', { name: 'Chiedi l’azzeramento' }));
    expect(await screen.findByText(/^Proposta registrata: .*Nessuna seconda persona può confermare: la richiesta resta ferma fino al.*Intanto il secondo fattore di Marta Gallo resta com’è\./)).toBeInTheDocument();
    const section = proposals();
    expect(await within(section).findByText(/Potrai liberarla dal.*se nessuno la annulla prima/)).toBeInTheDocument();
    expect(within(section).queryByRole('button', { name: /^Libera:/ })).toBeNull();
    await signOut(user);

    // Marta entra: l'avviso è in cima, prima di qualsiasi pagina
    await signIn(user, U.marta);
    const banner = await screen.findByRole('alert', { name: /Qualcuno ha chiesto di reimpostare il tuo accesso: se non sei stato tu a chiederlo, annulla/ });
    expect(banner).toHaveTextContent(/Anna Ricci ha chiesto il .* di azzerare il tuo secondo fattore/);
    expect(banner).toHaveTextContent(/se non la annulli, dal.*Anna Ricci potrà completarla/);
    await user.click(within(banner).getByRole('button', { name: 'Annulla la richiesta' }));
    expect(await screen.findByText(/^Richiesta annullata: nessuno potrà azzerare il tuo secondo fattore\. Anna Ricci e chi governa sono avvisati/)).toBeInTheDocument();
    expect(mockAuthState.proposals().find((p) => p.targetId === U.marta)!.status).toBe('cancelled');
    expect(mockAuthState.account(U.marta)!.mfaEnabled).toBe(true);
  });

  it('auth-0.1.13: la sessione non ha provato il codice → «Conferma che sei tu» con password e codice, poi la conferma riparte da sola; Annulla non invia nulla', async () => {
    mockAuthState.account(U.laura)!.mfaEnabled = true;
    const { user } = renderApp('/utenti');
    await signIn(user, U.franco);
    await user.click(await screen.findByRole('button', { name: 'Azzera il secondo fattore di Laura Conti' }));
    await user.click(within(screen.getByRole('dialog', { name: /Azzerare il secondo fattore di Laura Conti/ })).getByRole('button', { name: 'Chiedi l’azzeramento' }));
    await screen.findByText(/^Proposta registrata: /);
    await signOut(user);

    await signIn(user, U.roberto);
    // per esempio una sessione aperta prima della migrazione, o con un codice di recupero
    mockAuthState.forgetMfaProof();
    await goUsers(user);
    await user.click(await within(proposals()).findByRole('button', { name: /^Conferma:.*Laura Conti/ }));
    const confirm = await screen.findByRole('dialog', { name: /^Confermi\?/ });
    await user.click(within(confirm).getByRole('button', { name: 'Conferma' }));
    // prima volta: Annulla → non parte nulla e lo si dice
    let who = await screen.findByRole('dialog', { name: 'Conferma che sei tu' });
    expect(within(who).queryByRole('button', { name: /codice di recupero/ })).not.toBeInTheDocument();
    await user.click(within(who).getByRole('button', { name: 'Annulla' }));
    expect(await within(confirm).findByRole('alert')).toHaveTextContent('Non è partito nulla: per confermare una nomina servono la tua password e il codice a 6 cifre dell’app.');
    expect(mockAuthState.account(U.laura)!.mfaEnabled).toBe(true);
    // seconda volta: password e codice, poi la conferma riparte da sola
    await user.click(within(confirm).getByRole('button', { name: 'Conferma' }));
    who = await screen.findByRole('dialog', { name: 'Conferma che sei tu' });
    await user.type(within(who).getByLabelText('La tua password'), MOCK_PASSWORD);
    await user.type(within(who).getByLabelText('Codice a 6 cifre dell’app'), MOCK_TOTP);
    await user.click(within(who).getByRole('button', { name: 'Conferma e continua' }));
    await waitFor(() => expect(mockAuthState.account(U.laura)!.mfaEnabled).toBe(false));
    expect(await screen.findByText(/^Confermata: /)).toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: 'Conferma che sei tu' })).not.toBeInTheDocument();
  });

  it('dopo l’attesa chi ha proposto libera il collegamento; prima no (403 ROLE_RELEASE_NOT_YET in parole, con la data)', async () => {
    betaAlone();
    const { user } = renderApp('/utenti', U.anna);
    await signIn(user, U.anna);
    await user.click(await screen.findByRole('button', { name: 'Collegamento per una nuova password a Marta Gallo' }));
    expect(await screen.findByText(/^Proposta registrata: .*resta ferma fino al/)).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/password\/imposta\//);
    const p = mockAuthState.proposals().find((x) => x.targetId === U.marta && x.status === 'pending')!;
    // in anticipo: il server dice di no, con la data; il testo la porta
    const early = await confirmRoleProposal(p.id).catch((e: unknown) => e);
    expect(early).toBeInstanceOf(ApiError);
    expect((early as ApiError).code).toBe('ROLE_RELEASE_NOT_YET');
    expect(decideError(early)).toMatch(/^Non ancora: l’attesa finisce alle \d{2}:\d{2} del .*la liberi tu\.$/);

    mockAuthState.ageProposal(p.id, 73 * H);
    await signOut(user);
    await signIn(user, U.anna);
    await goUsers(user);
    expect(await screen.findByText(/^Proposte da confermare · una tocca a te/)).toBeInTheDocument();
    // la testata dice che cosa fare, anche senza nessuno da confermare
    expect(await screen.findByText(/^L’attesa di 72 ore è finita e nessuno l’ha annullata: puoi completare la richiesta/)).toBeInTheDocument();
    // attesa finita: niente più «perché si aspetta», solo che cosa fare
    expect(within(proposals()).queryByText(/Perché si aspetta/)).toBeNull();
    expect(proposals()).toHaveTextContent(/Che cosa fare: L’attesa è finita: chi ha proposto può liberare il collegamento/);
    await user.click(await within(proposals()).findByRole('button', { name: /^Libera:/ }));
    const d = await screen.findByRole('dialog', { name: /^Liberi la richiesta\?/ });
    expect(d).toHaveTextContent(/Diventi origine dell’account di Marta Gallo: per 12 mesi non confermi, non verifichi e non decidi sulle sue cose/);
    await user.click(within(d).getByRole('button', { name: 'Libera' }));
    // Marta ha già una password: è un collegamento per sceglierne una nuova, non un invito
    const link = await screen.findByRole('dialog', { name: 'Collegamento per una nuova password a Marta Gallo' });
    expect((within(link).getByLabelText('Collegamento per una nuova password') as HTMLInputElement).value).toMatch(/\/password\/imposta\/rst-/);
    expect(link).toHaveTextContent(/lo hai liberato tu dopo l’attesa, e ora sei legato all’account di Marta Gallo per 12 mesi/);
    expect(mockAuthState.proposals().find((x) => x.id === p.id)!.status).toBe('released');
  });

  it('una proposta non decisa in 14 giorni scade: si legge fra quelle chiuse, con che cosa fare', async () => {
    const { user } = renderApp('/utenti');
    await signIn(user, U.franco);
    await user.click(await screen.findByRole('button', { name: 'Invita una persona nuova' }));
    const dialog = await screen.findByRole('dialog', { name: 'Invita una persona nuova' });
    await user.type(within(dialog).getByLabelText('Nome e cognome'), 'Irene Galli');
    await user.type(within(dialog).getByLabelText('E-mail di lavoro'), 'irene.galli@alfa.example');
    await user.selectOptions(within(dialog).getByLabelText('Ruolo'), 'caio');
    await user.click(within(dialog).getByRole('button', { name: 'Proponi' }));
    const done = await screen.findByRole('dialog', { name: 'Proposta registrata per Irene Galli' });
    await user.click(within(done).getByRole('button', { name: 'Chiudi' }));
    expect(await within(proposals()).findByText(/Scade il .* se nessuno la decide/)).toBeInTheDocument();
    const p = mockAuthState.proposals().find((x) => x.status === 'pending')!;
    mockAuthState.ageProposal(p.id, 15 * 24 * H);
    await signOut(user);
    await signIn(user, U.roberto);
    await goUsers(user);
    const closed = await within(proposals()).findByText(/^Proposte già chiuse/);
    expect(closed.closest('details')).toHaveTextContent(/Scaduta.*nessuno l’ha decisa in tempo\. Se serve ancora, va fatta di nuovo\./);
    expect(within(proposals()).queryByRole('button', { name: /^Conferma:/ })).toBeNull();
    // l'avviso di scadenza porta alle proposte
    expect(notificationHref({ event: 'role.proposal_expired' } as never)).toMatch(/utenti/);
    expect(decidedText({ status: 'expired', decidedAt: null } as never)).toBe('Scaduta: nessuno l’ha decisa in tempo. Se serve ancora, va fatta di nuovo.');
  });

  it('chi conferma senza secondo fattore: 403 MFA_REQUIRED_TO_CONFIRM in parole, con il percorso a un clic', async () => {
    expect(mockAuth.confirmRequiresMfa).toBe(true); // sempre: chi conferma ha il secondo fattore
    const { user } = renderApp('/utenti');
    await signIn(user, U.franco);
    await user.click(await screen.findByRole('button', { name: 'Dai a Laura Conti l’amministrazione degli accessi' }));
    const dialog = await screen.findByRole('dialog', { name: 'Dai a Laura Conti l’amministrazione degli accessi' });
    await user.type(within(dialog).getByLabelText(/Perché/), 'Serve una seconda persona che gestisca gli accessi.');
    await user.click(within(dialog).getByRole('button', { name: 'Proponi' }));
    expect(await screen.findByText(/^Proposta registrata:/)).toBeInTheDocument();
    await signOut(user);

    await signIn(user, U.roberto, false);
    await goUsers(user);
    // detto prima del clic, con il percorso a un clic
    await within(proposals()).findByText(/Tocca a te, ma per confermare serve il secondo fattore attivo sul tuo accesso/);
    // M18: al posto di «Conferma» (che fallirebbe) il pulsante principale è il passo che la rende possibile
    expect(within(proposals()).queryByRole('button', { name: /^Conferma:/ })).not.toBeInTheDocument();
    expect(within(proposals()).getByRole('link', { name: 'Attiva il secondo fattore (2 minuti)' })).toHaveAttribute('href', '/il-mio-accesso');
    expect(within(proposals()).getByRole('button', { name: /^Rifiuta:/ })).toBeInTheDocument();
    expect(mockAuthState.account(U.laura)!.roles).not.toContain('admin');
  });

  it('regola dei 90 giorni: Franco era una seconda persona da poco, la nomina resta in attesa e dice perché e che cosa fare', async () => {
    betaAlone();
    mockAuthState.formerSecond(BETA, FRANCO);
    const { user } = renderApp('/utenti', U.anna);
    await signIn(user, U.anna);
    await user.click(await screen.findByRole('button', { name: 'Invita una persona nuova' }));
    const dialog = await screen.findByRole('dialog', { name: 'Invita una persona nuova' });
    await user.type(within(dialog).getByLabelText('Nome e cognome'), 'Bruno Neri');
    await user.type(within(dialog).getByLabelText('E-mail di lavoro'), 'bruno.neri@beta.example');
    await user.selectOptions(within(dialog).getByLabelText('Ruolo'), 'compliance');
    await user.click(within(dialog).getByRole('button', { name: 'Proponi' }));
    const done = await screen.findByRole('dialog', { name: 'Proposta registrata per Bruno Neri' });
    expect(done).toHaveTextContent(/Perché si aspetta: Oggi nessuna seconda persona ammessa può confermare/);
    expect(done).toHaveTextContent(/negli ultimi 90 giorni c’era qualcuno che poteva confermare/);
    expect(done).toHaveTextContent(/Che cosa fare: Riattiva o nomina un amministratore degli accessi o un membro del vertice/);
    expect(done).not.toHaveTextContent(/Periodo di attesa di 72 ore/);
    expect(within(done).queryByLabelText('Collegamento d’invito')).toBeNull();
    // non entra finché qualcuno non conferma
    expect(mockAuthState.account(USERS.find((u) => u.name === 'Bruno Neri')!.id)!.status).toBe('pending_confirmation');
  });
});

describe('M13 · parti in causa per origine e responsabile di un impiego (0.10.2)', () => {
  it('un rifiuto per origine si legge in parole, con chi può farlo al posto tuo', () => {
    const err = new ApiError(403, 'SEGREGATION_OF_DUTIES', 'Non puoi verificare questa azione: Laura Conti è stata creata da te', {
      partyReason: 'è stato creato da Franco Serra',
      deciders: [{ id: U.roberto, name: 'Roberto Lombardi', role: 'board' }],
    });
    const t = segregationText(err)!;
    expect(t).toContain(ORIGIN_NOTE);
    expect(t).toMatch(/Roberto Lombardi/);
    expect(t).not.toMatch(/SEGREGATION|partyReason/);
  });

  it('«Affida a un’altra persona» usa le persone ammesse dal server: l’auditor c’è ma non si sceglie, il vertice sì', async () => {
    const { user } = renderApp(`/sistemi/${SYS.sistema001}`, U.franco);
    await user.click(await screen.findByRole('button', { name: 'Affida a un’altra persona' }));
    const dialog = await screen.findByRole('dialog', { name: /^Affida «.+» a un’altra persona$/ });
    const select = within(dialog).getByLabelText('Nuovo responsabile') as HTMLSelectElement;
    await waitFor(() => expect(select.options.length).toBeGreaterThan(2));
    const elena = [...select.options].find((o) => o.value === U.elena)!;
    expect(elena.disabled).toBe(true);
    expect(elena.textContent).toMatch(/non può: un auditor non può essere responsabile di impieghi/);
    const roberto = [...select.options].find((o) => o.value === U.roberto)!;
    expect(roberto.disabled).toBe(false);
  });
});

describe('M23 · trasparenza sulle credenziali nelle nomine (auth-0.1.15–0.1.17)', () => {
  it('chi conferma legge da dove vengono le credenziali; alla conferma si azzerano e il collegamento nuovo va a chi conferma, mai a chi propone', async () => {
    const at = Date.parse('2026-11-02T09:00:00Z');
    mockAuthState.addOrigin(U.paolo, U.franco, 'credential_reset', at);
    const { user } = renderApp('/utenti');
    await signIn(user, U.franco);
    // auth-0.1.15: Franco è CAIO e amministra gli accessi: l'avviso del server sta vicino al pulsante, identico
    expect(await screen.findByText(/^Le persone che crei o nomini non potranno decidere sulle tue richieste per 12 mesi/)).toBeInTheDocument();
    // elenco persone: indirizzo non confermato (password temporanea) e confermato per chi è entrato con la sua
    const paoloRow = (await screen.findByText('Paolo Greco', { selector: '.users-table__name' })).closest('tr')!;
    expect(paoloRow).toHaveTextContent('indirizzo non confermato');
    const lauraRow = screen.getByText('Laura Conti', { selector: '.users-table__name' }).closest('tr')!;
    expect(lauraRow).toHaveTextContent('indirizzo confermato');
    await user.click(screen.getByRole('button', { name: 'Cambia il ruolo di Paolo Greco' }));
    const dialog = await screen.findByRole('dialog', { name: 'Cambia il ruolo di Paolo Greco' });
    await user.selectOptions(within(dialog).getByLabelText('Nuovo ruolo'), 'compliance');
    await user.type(within(dialog).getByLabelText(/Perché cambia/), 'Passa alla conformità da gennaio.');
    await user.click(within(dialog).getByRole('button', { name: 'Proponi: Compliance' }));
    expect(await screen.findByText(/^Proposta registrata: .*Paolo Greco/)).toBeInTheDocument();
    await signOut(user);

    await signIn(user, U.roberto);
    await goUsers(user);
    const section = proposals();
    const sentence = await within(section).findByText(/^Creata da riga di comando o dai dati iniziali/);
    expect(sentence.closest('.proposal-cred__sentence')).toHaveTextContent(
      'Credenziali: Creata da riga di comando o dai dati iniziali (nessuna persona dell’organizzazione l’ha creata). L’indirizzo e-mail NON è confermato dalla persona. Hanno avuto in mano le sue credenziali: Franco Serra ha ricevuto il suo collegamento di reimpostazione (2026-11-02). Alla conferma le sue credenziali saranno azzerate (password, secondo fattore, sessioni) e il nuovo collegamento andrà a chi conferma, che lo consegna di persona: mai a chi propone.',
    );
    const facts = within(section).getByText('Dettagli sulle credenziali').closest('details')!;
    expect(facts).toHaveTextContent(/Indirizzo e-mail\s*non confermato dalla persona/);
    expect(facts).toHaveTextContent(/Franco Serra ha ricevuto il suo collegamento di reimpostazione/);
    expect(facts).toHaveTextContent(/credenziali azzerate; collegamento nuovo: a chi conferma, da consegnare di persona/);
    await user.click(within(section).getByRole('button', { name: /^Conferma:.*Paolo Greco/ }));
    const confirm = await screen.findByRole('dialog', { name: /^Confermi\?/ });
    expect(confirm).toHaveTextContent('Il cambio vale subito. Le credenziali di Paolo Greco si azzerano (password, secondo fattore, sessioni) e il collegamento nuovo lo ricevi tu, da consegnare di persona: mai a Franco Serra.');
    expect(confirm).toHaveTextContent(/Credenziali: Creata da riga di comando/);
    await user.click(within(confirm).getByRole('button', { name: 'Conferma' }));
    const link = await screen.findByRole('dialog', { name: 'Collegamento per una nuova password a Paolo Greco' });
    expect(link).toHaveTextContent(/consegnagli questo collegamento di persona .* non darlo mai a Franco Serra, che ha proposto la nomina/);
    expect((within(link).getByRole('textbox') as HTMLInputElement).value).toMatch(/\/password\/imposta\//);
    expect(screen.getByText(/^Confermata: .*Le credenziali di Paolo Greco sono state azzerate\. Non c’erano sessioni aperte\. Il collegamento nuovo l’hai ricevuto tu: consegnalo di persona\. Il codice di attivazione lo legge Franco Serra: servono entrambi\./)).toBeInTheDocument();
    await user.click(within(link).getByRole('button', { name: 'Chiudi' }));
    // elenco persone (lo vede chi amministra gli accessi): in attesa del collegamento nuovo, e chi ha avuto in mano le credenziali
    await signOut(user);
    await signIn(user, U.franco);
    await goUsers(user);
    const row = (await screen.findByText('Paolo Greco', { selector: '.users-table__name' })).closest('tr')!;
    await waitFor(() => expect(row).toHaveTextContent('Credenziali azzerate: in attesa del collegamento nuovo'));
    expect(row).toHaveTextContent('Le credenziali sono passate da: Franco Serra, Roberto Lombardi');
    expect(mockAuthState.account(U.paolo)!.password).toBeNull();
  });

  it('proposta che nessuno può confermare: lo stato si legge nel riepilogo e sulla riga; il ruolo access_admin ha la sua etichetta', async () => {
    betaAlone();
    mockAuthState.formerSecond(BETA, FRANCO);
    const { user } = renderApp('/utenti', U.anna);
    await signIn(user, U.anna);
    await user.click(await screen.findByRole('button', { name: 'Invita una persona nuova' }));
    const dialog = await screen.findByRole('dialog', { name: 'Invita una persona nuova' });
    expect(within(dialog).getByRole('option', { name: 'Amministratore degli accessi (senza ruolo di governo)' })).toHaveValue('access_admin');
    await user.type(within(dialog).getByLabelText('Nome e cognome'), 'Bruno Neri');
    await user.type(within(dialog).getByLabelText('E-mail di lavoro'), 'bruno.neri@beta.example');
    await user.selectOptions(within(dialog).getByLabelText('Ruolo'), 'compliance');
    await user.click(within(dialog).getByRole('button', { name: 'Proponi' }));
    const done = await screen.findByRole('dialog', { name: 'Proposta registrata per Bruno Neri' });
    expect(within(done).getByText('In attesa: nessuno può confermare')).toBeInTheDocument();
    await user.click(within(done).getByRole('button', { name: 'Chiudi' }));
    expect(await within(proposals()).findByText('In attesa: nessuno può confermare')).toBeInTheDocument();
    // «Che cosa fa ogni ruolo»: anche l'amministratore degli accessi senza ruolo di governo
    expect(screen.getByText('Amministratore degli accessi (senza ruolo di governo):')).toBeInTheDocument();
  });
});
