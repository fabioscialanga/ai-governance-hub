import { describe, expect, it } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import type { UserEvent } from '@testing-library/user-event';
import { delay, http, HttpResponse } from 'msw';
import { server } from '../../mocks/server';
import { MOCK_PASSWORD, MOCK_TEMP_PASSWORD, MOCK_TOTP, mockAuth, mockAuthState } from '../../mocks/auth';
import { U } from '../../mocks/data';
import { renderApp } from '../../test/render';
import { findMenuLink, fullMenu, openFootMenu, signOutFromMenu } from '../../test/menu';
import { passwordStrength, safeNext } from '../../api/auth';

const FRANCO = 'franco.serra@alfa.example';
const LAURA = 'laura.conti@alfa.example';
const RINALDI = 'marco.rinaldi@alfa.example';
/** Procurement: per il suo ruolo il secondo fattore non è obbligatorio, quindi entra con la sola password. */
const CHIARA = 'chiara.bassi@alfa.example';
const CHIARA_ID = '20000000-0000-4000-8000-000000000007';

async function signIn(user: UserEvent, email: string, password = MOCK_PASSWORD) {
  const field = await screen.findByLabelText('E-mail di lavoro');
  await user.clear(field);
  await user.type(field, email);
  await user.type(screen.getByLabelText('Password'), password);
  await user.click(screen.getByRole('button', { name: 'Accedi' }));
}

/** Franco (CAIO e amministratore: secondo fattore obbligatorio, qui già attivato) entra con password e codice. */
async function signInFranco(user: UserEvent) {
  mockAuthState.account(U.franco)!.mfaEnabled = true;
  await signIn(user, FRANCO);
  await user.type(await screen.findByLabelText('Codice a 6 cifre'), MOCK_TOTP);
  await screen.findByText('Franco Serra', { selector: '.user-card__name' });
}

/** Accesso vero senza modalità dimostrativa. */
function strict() {
  mockAuth.demoMode = false;
}

describe('Destinazione dopo l’accesso (niente open redirect)', () => {
  it('accetta solo percorsi interni', () => {
    expect(safeNext('/sistemi?x=1')).toBe('/sistemi?x=1');
    for (const bad of ['//evil.example', 'https://evil.example', '/\\evil.example', 'javascript:alert(1)', '/accedi', '/password/cambia', '', null, '/a\nb']) {
      expect(safeNext(bad)).toBe('/');
    }
  });

  it('l’indicatore della password segue la lunghezza minima', () => {
    expect(passwordStrength('corta', 12).level).toBe(0);
    expect(passwordStrength('una frase lunga per entrare', 12).level).toBe(3);
  });

  it('?next= esterno porta comunque alla dashboard', async () => {
    strict();
    const { user } = renderApp('/accedi?next=%2F%2Fevil.example');
    await signIn(user, CHIARA);
    expect(await screen.findByRole('navigation', { name: 'Navigazione principale' })).toBeInTheDocument();
    expect(await screen.findByText('Chiara Bassi', { selector: '.user-card__name' })).toBeInTheDocument();
  });
});

describe('Backend di prima (GET /auth/config → 404)', () => {
  it('resta tutto come prima: utente demo, nessuna pagina di accesso, nessuna chiamata di sessione', async () => {
    mockAuth.legacy = true;
    const seen: string[] = [];
    server.events.on('request:start', ({ request }) => seen.push(new URL(request.url).pathname));
    renderApp('/sistemi');
    expect(await screen.findByRole('heading', { level: 1, name: 'Impieghi AI' })).toBeInTheDocument();
    expect(await screen.findByLabelText('Utente demo')).toBeInTheDocument();
    expect(screen.queryByText('Modalità dimostrativa')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Esci' })).not.toBeInTheDocument();
    expect(seen).toContain('/api/v1/auth/config');
    expect(seen).not.toContain('/api/v1/auth/session');
    server.events.removeAllListeners();
  });

  it('anche un errore di rete su /auth/config lascia il comportamento di prima', async () => {
    server.use(http.get('*/api/v1/auth/config', () => HttpResponse.error()));
    renderApp('/');
    expect(await screen.findByLabelText('Utente demo')).toBeInTheDocument();
  });
});

describe('Modalità dimostrativa del server (demoMode: true)', () => {
  it('gli utenti demo restano, dichiarati come modalità dimostrativa', async () => {
    const { user } = renderApp('/');
    expect(await screen.findByLabelText('Utente demo')).toBeInTheDocument();
    expect(screen.getByText('Modalità dimostrativa')).toBeInTheDocument();
    await openFootMenu(user);
    await user.click(screen.getByRole('link', { name: 'Accedi con il tuo account' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Accedi' })).toBeInTheDocument();
    // sezione discreta, richiusa: l'accesso vero resta protagonista
    // il selettore della lingua è anch'esso un gruppo: si prende la sezione <details> della demo
    const demo = screen.getByText(/Solo per provare/).closest('details')!;
    expect(demo).not.toHaveAttribute('open');
    await user.click(within(demo).getByText(/Solo per provare/));
    await user.selectOptions(within(demo).getByLabelText('Persona della demo'), U.laura);
    await user.click(within(demo).getByRole('button', { name: 'Entra come questa persona' }));
    expect(await screen.findByText(/vista Compliance/)).toBeInTheDocument();
  });
});

describe('Accesso con e-mail e password', () => {
  it('senza sessione ogni pagina porta a /accedi; dopo l’accesso si torna dove si voleva, con la sessione vera', async () => {
    strict();
    const headers: { demo: string | null; csrf: string | null; method: string; path: string }[] = [];
    server.events.on('request:start', ({ request }) =>
      headers.push({ demo: request.headers.get('X-Demo-User'), csrf: request.headers.get('X-CSRF-Token'), method: request.method, path: new URL(request.url).pathname }),
    );
    const { user } = renderApp('/attivita');
    expect(await screen.findByRole('heading', { level: 1, name: 'Accedi' })).toBeInTheDocument();
    expect(screen.queryByText('Modalità dimostrativa')).not.toBeInTheDocument();
    expect(screen.getByLabelText('E-mail di lavoro')).toHaveAttribute('autocomplete', 'username');
    expect(screen.getByLabelText('Password')).toHaveAttribute('autocomplete', 'current-password');
    // mostra/nascondi
    expect(screen.getByLabelText('Password')).toHaveAttribute('type', 'password');
    await user.click(screen.getByRole('button', { name: /Mostra/ }));
    expect(screen.getByLabelText('Password')).toHaveAttribute('type', 'text');
    await user.click(screen.getByRole('button', { name: /Nascondi/ }));

    await signIn(user, CHIARA);
    expect(await screen.findByRole('heading', { level: 1, name: 'Le mie attività' })).toBeInTheDocument();
    expect(screen.getByText('Chiara Bassi', { selector: '.user-card__name' })).toBeInTheDocument();
    expect(screen.queryByLabelText('Utente demo')).not.toBeInTheDocument();
    // le chiamate dei dati non portano l'utente demo
    expect(headers.filter((h) => h.path === '/api/v1/me').every((h) => h.demo === null)).toBe(true);
    // niente segreti salvati nel browser
    const stored = [...Object.values(window.localStorage), ...Object.values(window.sessionStorage)].join(' ');
    expect(stored).not.toContain(MOCK_PASSWORD);
    expect(stored).not.toContain(mockAuthState.session()!.csrf);
    // nella sessione del browser c'è solo lo stato aperto/chiuso dei gruppi del menu (M20), nessun dato d'accesso
    expect(Object.keys(window.sessionStorage).filter((k) => k !== 'agh.navOpen')).toEqual([]);
    server.events.removeAllListeners();
  });

  it('le richieste che modificano rimandano il token anti-CSRF', async () => {
    strict();
    const seen: { path: string; csrf: string | null }[] = [];
    server.events.on('request:start', ({ request }) => {
      if (request.method === 'POST') seen.push({ path: new URL(request.url).pathname, csrf: request.headers.get('X-CSRF-Token') });
    });
    const { user } = renderApp('/');
    await signIn(user, CHIARA);
    await signOutFromMenu(user);
    expect(await screen.findByText(/Sei uscito/)).toBeInTheDocument();
    const out = seen.find((s) => s.path === '/api/v1/auth/logout');
    expect(out?.csrf).toBeTruthy();
    expect(mockAuthState.session()).toBeNull();
    server.events.removeAllListeners();
  });

  it('credenziali sbagliate: messaggio unico; dopo 5 tentativi attesa con conto alla rovescia', async () => {
    strict();
    const { user } = renderApp('/accedi');
    await signIn(user, 'nessuno@alfa.example', 'sbagliata-123');
    expect(await screen.findByRole('alert')).toHaveTextContent('E-mail o password non corretti');
    await signIn(user, FRANCO, 'sbagliata-123');
    expect(await screen.findByRole('alert')).toHaveTextContent('E-mail o password non corretti');
    expect(screen.getByLabelText('Password')).toHaveValue('');
    for (let i = 0; i < 4; i++) await signIn(user, FRANCO, 'sbagliata-123');
    expect(await screen.findByText(/Troppi tentativi/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Accedi' })).toBeDisabled();
    expect(screen.getByText(/^\d:\d\d$/)).toBeInTheDocument();
  });

  it('rallentamento del server (fino a 8 s): «Sto entrando…» regge con un avviso, e nessun doppio invio', async () => {
    strict();
    let calls = 0;
    server.use(
      http.post('*/api/v1/auth/login', async () => {
        calls++;
        await delay(3600);
      }),
    );
    const { user } = renderApp('/accedi');
    await signIn(user, CHIARA);
    const button = screen.getByRole('button', { name: /Sto entrando/ });
    expect(button).toBeDisabled();
    await user.keyboard('{Enter}');
    expect(await screen.findByText(/Ci vuole qualche secondo in più del solito/, undefined, { timeout: 5000 })).toBeInTheDocument();
    expect(await screen.findByText('Chiara Bassi', { selector: '.user-card__name' }, { timeout: 5000 })).toBeInTheDocument();
    expect(calls).toBe(1);
  });

  it('429 breve del rallentamento per IP: attesa di pochi secondi, poi si riprova', async () => {
    strict();
    server.use(
      http.post('*/api/v1/auth/login', () =>
        HttpResponse.json({ error: { code: 'TOO_MANY_ATTEMPTS', message: 'Troppi tentativi', details: { retryAfterSeconds: 2 } } }, { status: 429, headers: { 'Retry-After': '2' } }),
        { once: true },
      ),
    );
    const { user } = renderApp('/accedi');
    await signIn(user, CHIARA);
    expect(await screen.findByText(/Troppi tentativi/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Accedi' })).toBeDisabled();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Accedi' })).toBeEnabled(), { timeout: 4000 });
    await user.type(screen.getByLabelText('Password'), MOCK_PASSWORD);
    await user.click(screen.getByRole('button', { name: 'Accedi' }));
    expect(await screen.findByText('Chiara Bassi', { selector: '.user-card__name' })).toBeInTheDocument();
  });

  it('account disattivato: lo dice dopo la password giusta', async () => {
    strict();
    const { user } = renderApp('/accedi');
    await signIn(user, 'giulia.moretti@alfa.example');
    expect(await screen.findByRole('alert')).toHaveTextContent('account è disattivato');
  });
});

describe('Secondo fattore', () => {
  it('codice sbagliato, poi codice giusto incollato: si entra da solo', async () => {
    strict();
    const { user } = renderApp('/accedi');
    await signIn(user, LAURA);
    expect(await screen.findByRole('heading', { level: 1, name: 'Secondo fattore' })).toBeInTheDocument();
    const code = screen.getByLabelText('Codice a 6 cifre');
    expect(code).toHaveAttribute('autocomplete', 'one-time-code');
    expect(code).toHaveAttribute('inputmode', 'numeric');
    await user.type(code, '000000');
    expect(await screen.findByRole('alert')).toHaveTextContent('Il codice non è corretto');
    await user.click(screen.getByLabelText('Codice a 6 cifre'));
    await user.paste('123 456');
    expect(await screen.findByText('Laura Conti', { selector: '.user-card__name' })).toBeInTheDocument();
  });

  it('con un codice di recupero', async () => {
    strict();
    const { user } = renderApp('/accedi');
    await signIn(user, LAURA);
    await user.click(await screen.findByRole('button', { name: 'Usa un codice di recupero' }));
    await user.type(screen.getByLabelText('Codice di recupero'), 'k7qf-2m9x');
    await user.click(screen.getByRole('button', { name: 'Verifica' }));
    expect(await screen.findByText('Laura Conti', { selector: '.user-card__name' })).toBeInTheDocument();
    expect(mockAuthState.account(U.laura)!.recoveryCodes).not.toContain('K7QF-2M9X');
  });

  it('attivazione obbligata: QR locale, verifica, codici di recupero da confermare', async () => {
    strict();
    const { user } = renderApp('/accedi');
    await signIn(user, RINALDI);
    expect(await screen.findByRole('heading', { level: 1, name: 'Attiva il secondo fattore' })).toBeInTheDocument();
    expect(await screen.findByRole('img', { name: /Codice QR/ })).toBeInTheDocument();
    expect(screen.getByText(/JBSW Y3DP/)).toBeInTheDocument();
    await user.type(screen.getByLabelText('Codice a 6 cifre'), MOCK_TOTP);
    const codes = await screen.findByRole('list', { name: 'Codici di recupero' });
    expect(within(codes).getAllByRole('listitem')).toHaveLength(10);
    const go = screen.getByRole('button', { name: 'Continua' });
    expect(go).toBeDisabled();
    await user.click(screen.getByLabelText('Li ho salvati in un posto sicuro'));
    await user.click(go);
    expect(await screen.findByText('Marco Rinaldi', { selector: '.user-card__name' })).toBeInTheDocument();
  });
});

describe('Primo ingresso, password dimenticata, invito', () => {
  it('password provvisoria: prima si sceglie la propria, poi si entra', async () => {
    strict();
    const { user } = renderApp('/sistemi');
    await signIn(user, 'paolo.greco@alfa.example', MOCK_TEMP_PASSWORD);
    expect(await screen.findByRole('heading', { level: 1, name: 'Scegli la tua password' })).toBeInTheDocument();
    await user.type(screen.getByLabelText('Password attuale'), MOCK_TEMP_PASSWORD);
    await user.type(screen.getByLabelText('Nuova password'), 'una frase lunga e mia');
    await user.type(screen.getByLabelText('Scrivila di nuovo'), 'una frase lunga e mia');
    await user.click(screen.getByRole('button', { name: 'Salva ed entra' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Impieghi AI' })).toBeInTheDocument();
  });

  it('password dimenticata: conferma neutra', async () => {
    strict();
    const { user } = renderApp('/accedi');
    await user.click(await screen.findByRole('link', { name: 'Password dimenticata?' }));
    await user.type(await screen.findByLabelText('E-mail di lavoro'), 'chiunque@altrove.example');
    await user.click(screen.getByRole('button', { name: 'Chiedi una nuova password' }));
    // auth-0.1.24: il testo vale sia con il collegamento diretto sia con la sola conferma
    expect(await screen.findByText(/Se l’indirizzo è registrato riceverai un’e-mail: un collegamento per scegliere la nuova password, oppure la conferma della richiesta\./)).toBeInTheDocument();
    expect(screen.getByText(/Il collegamento vale 30 minuti e si usa una volta sola/)).toBeInTheDocument();
  });

  it('invito valido: regole prima, controllo delle due password, errore del server spiegato, poi fatto', async () => {
    strict();
    const { user } = renderApp('/password/imposta/invito-valido');
    expect(await screen.findByRole('heading', { level: 1, name: 'Benvenuto: scegli la tua password' })).toBeInTheDocument();
    expect(screen.getByDisplayValue('sara.vitale@alfa.example')).toHaveAttribute('autocomplete', 'username');
    expect(screen.getByText(/almeno 12 caratteri/)).toBeInTheDocument();
    expect(screen.getByLabelText('Nuova password')).toHaveAttribute('autocomplete', 'new-password');
    await user.type(screen.getByLabelText('Nuova password'), 'password-facile-1');
    await user.type(screen.getByLabelText('Scrivila di nuovo'), 'password-diversa-1');
    await user.click(screen.getByRole('button', { name: 'Salva la password' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('non coincidono');
    await user.clear(screen.getByLabelText('Scrivila di nuovo'));
    await user.type(screen.getByLabelText('Scrivila di nuovo'), 'password-facile-1');
    await user.click(screen.getByRole('button', { name: 'Salva la password' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('tra le password più usate');
    await user.clear(screen.getByLabelText('Nuova password'));
    await user.clear(screen.getByLabelText('Scrivila di nuovo'));
    await user.type(screen.getByLabelText('Nuova password'), 'il mio orto in collina');
    await user.type(screen.getByLabelText('Scrivila di nuovo'), 'il mio orto in collina');
    await user.click(screen.getByRole('button', { name: 'Salva la password' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Password impostata' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Vai all’accesso' }));
    expect(await screen.findByLabelText('E-mail di lavoro')).toHaveValue('sara.vitale@alfa.example');
  });

  it('invito scaduto: spiega che cosa fare', async () => {
    strict();
    renderApp('/password/imposta/invito-scaduto');
    expect(await screen.findByRole('heading', { level: 1, name: 'Il collegamento è scaduto' })).toBeInTheDocument();
    expect(screen.getByText(/chiedi all’amministratore/)).toBeInTheDocument();
    expect(screen.queryByLabelText('Nuova password')).not.toBeInTheDocument();
  });
});

describe('Scadenza della sessione', () => {
  it('un 401 durante il lavoro riporta all’accesso conservando la destinazione', async () => {
    strict();
    const { user } = renderApp('/');
    await signIn(user, CHIARA);
    await screen.findByText('Chiara Bassi', { selector: '.user-card__name' });
    // la mappa del cruscotto legge l'elenco degli impieghi (nomi brevi): aspettiamo che abbia finito,
    // così il 401 qui sotto cade proprio sull'apertura del registro
    let systemsRead = 0;
    const onEnd = ({ request }: { request: Request }) => { if (new URL(request.url).pathname.endsWith('/api/v1/systems')) systemsRead += 1; };
    server.events.on('request:end', onEnd);
    await waitFor(() => expect(systemsRead).toBeGreaterThan(0));
    server.events.removeListener('request:end', onEnd);
    // la sessione scade «sul server» proprio mentre si apre il registro
    server.use(
      http.get('*/api/v1/systems', () => HttpResponse.json({ error: { code: 'UNAUTHENTICATED', message: 'Autenticazione richiesta', details: {} } }, { status: 401 }), { once: true }),
    );
    await user.click(await within(screen.getByRole('navigation', { name: 'Navigazione principale' })).findByRole('link', { name: /Impieghi AI/ }));
    expect(await screen.findByText(/La sessione è scaduta/)).toBeInTheDocument();
    await signIn(user, CHIARA);
    expect(await screen.findByRole('heading', { level: 1, name: 'Impieghi AI' })).toBeInTheDocument();
  });

  it('avviso prima della scadenza per inattività: «Resta collegato» la allunga', async () => {
    strict();
    mockAuth.idleTimeoutSeconds = 3;
    const { user } = renderApp('/');
    await signIn(user, CHIARA);
    const dialog = await screen.findByRole('dialog', { name: 'Sei ancora qui?' }, { timeout: 4000 });
    await user.click(within(dialog).getByRole('button', { name: 'Resta collegato' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Sei ancora qui?' })).not.toBeInTheDocument());
    expect(mockAuthState.session()).not.toBeNull();
  });

  it('senza risposta, allo scadere si torna all’accesso', async () => {
    strict();
    mockAuth.idleTimeoutSeconds = 2;
    const { user } = renderApp('/');
    await signIn(user, CHIARA);
    expect(await screen.findByText(/dopo un periodo senza attività/, undefined, { timeout: 5000 })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: 'Accedi' })).toBeInTheDocument();
  });
});

describe('Amministrazione degli accessi', () => {
  it('l’amministratore invita, disattiva e azzera il secondo fattore', async () => {
    strict();
    mockAuthState.setStrict(true); // auth-0.1.20: doppia conferma accesa (le richieste per chi governa)
    const { user } = renderApp('/');
    await signInFranco(user);
    await user.click(await findMenuLink('Utenti e accessi'));
    expect(await screen.findByRole('heading', { level: 1, name: 'Utenti e accessi' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Invia invito a Chiara Bassi' })).not.toBeInTheDocument();
    await user.click(await screen.findByRole('button', { name: 'Invia invito a Sara Vitale' }));
    const invite = await screen.findByRole('dialog', { name: 'Invito per Sara Vitale' });
    expect((within(invite).getByLabelText('Collegamento d’invito') as HTMLInputElement).value).toMatch(/\/password\/imposta\/inv-/);
    await user.click(within(invite).getByRole('button', { name: 'Chiudi' }));

    // chi ha già una password e l'ha dimenticata: lo stesso comando dà il collegamento per reimpostarla (purpose: reset)
    await user.click(screen.getByRole('button', { name: 'Collegamento per una nuova password a Chiara Bassi' }));
    const reset = await screen.findByRole('dialog', { name: 'Nuova password per Chiara Bassi' });
    expect((within(reset).getByLabelText('Collegamento per reimpostare la password') as HTMLInputElement).value).toMatch(/\/password\/imposta\/rst-/);
    await user.click(within(reset).getByRole('button', { name: 'Chiudi' }));
    expect(screen.queryByRole('button', { name: 'Collegamento per una nuova password a Franco Serra' })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Disattiva Elena Marchi' }));
    // auth-0.1.5 + T-191: prima di disattivare si dice, presidio per presidio, che cosa succede ai suoi incarichi
    const off = screen.getByRole('dialog', { name: 'Disattivare Elena Marchi?' });
    expect(off).toHaveTextContent(/Sorveglianza umana:.*incarichi di revisore si chiudono oggi/);
    expect(off).toHaveTextContent(/passa a un altro auditor indipendente; se non c’è nessuno resta sospesa/);
    expect(off).toHaveTextContent(/non passano da sole.*«Manca chi può farlo»/);
    expect(off).toHaveTextContent(/gli incarichi già passati restano a chi li ha ricevuti/);
    // auth-0.1.10: è l'unica auditor; il server non blocca, l'avviso e la conferma esplicita sono del frontend
    expect(off).toHaveTextContent(/l’unico auditor attivo.*nessuna verifica indipendente potrà essere condotta/);
    expect(within(off).getByRole('button', { name: 'Disattiva' })).toBeDisabled();
    await user.click(within(off).getByRole('checkbox', { name: /Ho capito che cosa resta scoperto/ }));
    await user.click(within(off).getByRole('button', { name: 'Disattiva' }));
    // auth-0.1.19: con la doppia conferma accesa disattivare chi governa è una richiesta; le sessioni si chiudono subito
    expect(await screen.findByText(/^Proposta registrata: .*(Intanto si è chiusa|Intanto si sono chiuse|Non aveva sessioni aperte)/)).toBeInTheDocument();
    expect(mockAuthState.account('20000000-0000-4000-8000-000000000008')!.status).toBe('active');

    await user.click(screen.getByRole('button', { name: 'Azzera il secondo fattore di Laura Conti' }));
    const confirm = screen.getByRole('dialog', { name: /Azzerare il secondo fattore/ });
    // auth-0.1.11: Laura è Compliance (governo): l'azzeramento è una richiesta che conferma una seconda persona
    expect(confirm).toHaveTextContent(/è una richiesta: il secondo fattore si azzera solo quando la conferma una seconda persona/);
    await user.click(within(confirm).getByRole('button', { name: 'Chiedi l’azzeramento' }));
    expect(await screen.findByText(/^Proposta registrata: azzerare il secondo fattore di Laura Conti.*fino ad allora non cambia niente/)).toBeInTheDocument();
    expect(mockAuthState.account(U.laura)!.mfaEnabled).toBe(true);
    // il proprio secondo fattore non si azzera da qui (409 CANNOT_RESET_SELF): niente pulsante, spiegazione
    expect(screen.queryByRole('button', { name: 'Azzera il secondo fattore di Franco Serra' })).not.toBeInTheDocument();
    expect(screen.getByText('Il tuo secondo fattore lo gestisci da «Il mio accesso».')).toBeInTheDocument();
  });

  it('chi ha chiesto «password dimenticata» sta in cima, evidenziato; l’evidenza sparisce dopo la nuova password', async () => {
    strict();
    const { user } = renderApp('/password/dimenticata');
    await user.type(await screen.findByLabelText('E-mail di lavoro'), CHIARA);
    await user.click(screen.getByRole('button', { name: 'Chiedi una nuova password' }));
    await screen.findByText(/Se l’indirizzo è registrato riceverai/);
    expect(mockAuthState.account(CHIARA_ID)!.resetRequestedAt).toBeTruthy();
    await user.click(screen.getByRole('link', { name: 'Torna all’accesso' }));
    await signInFranco(user);
    await user.click(await findMenuLink('Utenti e accessi'));
    const badge = await screen.findByText(/Ha chiesto una nuova password il/);
    const row = badge.closest('tr')!;
    expect(row).toHaveClass('users-table__asked');
    expect(row.parentElement!.querySelector('tr')).toBe(row);
    expect(within(row).getByRole('button', { name: 'Collegamento per una nuova password a Chiara Bassi' })).toHaveClass('btn--primary');
    // la richiesta è soddisfatta (nuova password impostata): al prossimo aggiornamento l'evidenza sparisce
    mockAuthState.account(CHIARA_ID)!.resetRequestedAt = null;
    await user.click(within(screen.getByRole('navigation', { name: 'Navigazione principale' })).getByRole('link', { name: /Impieghi AI/ }));
    await user.click(await findMenuLink('Utenti e accessi'));
    await screen.findByRole('button', { name: 'Collegamento per una nuova password a Chiara Bassi' });
    await waitFor(() => expect(screen.queryByText(/Ha chiesto una nuova password il/)).not.toBeInTheDocument());
  });

  it('chi non è amministratore non vede la voce né la pagina', async () => {
    strict();
    const { user } = renderApp('/utenti');
    await signIn(user, CHIARA);
    expect(await screen.findByText('Pagina riservata all’amministratore degli accessi.')).toBeInTheDocument();
    expect(within(await fullMenu()).queryByRole('link', { name: 'Utenti e accessi' })).not.toBeInTheDocument();
  });
});

describe('Il mio accesso', () => {
  it('cambio password, attivazione e disattivazione del secondo fattore (con la sessione che ruota)', async () => {
    strict();
    const { user } = renderApp('/il-mio-accesso');
    await signIn(user, CHIARA);
    expect(await screen.findByRole('heading', { level: 1, name: 'Il mio accesso' })).toBeInTheDocument();
    expect(screen.getByText(/ti scolleghiamo da soli/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Cambia la password' }));
    await user.type(screen.getByLabelText('Password attuale'), 'sbagliata-davvero');
    await user.type(screen.getByLabelText('Nuova password'), 'il mio orto in collina');
    await user.type(screen.getByLabelText('Scrivila di nuovo'), 'il mio orto in collina');
    await user.click(screen.getByRole('button', { name: 'Cambia la password' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('La password attuale non è corretta');
    await user.type(screen.getByLabelText('Password attuale'), MOCK_PASSWORD);
    await user.click(screen.getByRole('button', { name: 'Cambia la password' }));
    expect(await screen.findByText(/Password cambiata/)).toBeInTheDocument();
    const afterChange = mockAuthState.session()!.csrf;

    await user.click(screen.getByRole('button', { name: 'Attiva il secondo fattore' }));
    // auth-0.1.2: con la sessione già aperta serve anche la password attuale (spiegata)
    expect(await screen.findByText(/Te la chiediamo per sicurezza/)).toBeInTheDocument();
    await user.type(await screen.findByLabelText('Codice a 6 cifre'), MOCK_TOTP);
    await user.click(screen.getByRole('button', { name: 'Verifica e attiva' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Scrivi la tua password attuale');
    expect(mockAuthState.account(CHIARA_ID)!.mfaEnabled).toBe(false);
    await user.type(screen.getByLabelText('La tua password attuale', { selector: 'input' }), 'sbagliata-davvero');
    await user.click(screen.getByRole('button', { name: 'Verifica e attiva' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('La password non è corretta');
    expect(mockAuthState.account(CHIARA_ID)!.mfaEnabled).toBe(false);
    await user.type(screen.getByLabelText('La tua password attuale', { selector: 'input' }), 'il mio orto in collina');
    await user.type(screen.getByLabelText('Codice a 6 cifre'), MOCK_TOTP);
    const codes = await screen.findByRole('list', { name: 'Codici di recupero' });
    const recovery = within(codes).getAllByRole('listitem')[0].textContent!;
    expect(recovery).toMatch(/^[A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4}$/);
    await user.click(await screen.findByLabelText('Li ho salvati in un posto sicuro'));
    await user.click(screen.getByRole('button', { name: 'Continua' }));
    expect(await screen.findByText(/Secondo fattore attivo: dal prossimo accesso/)).toBeInTheDocument();
    expect(screen.getAllByText(/abbiamo chiuso le sessioni aperte su altri computer/).length).toBeGreaterThan(0);
    expect(mockAuthState.account(CHIARA_ID)!.mfaEnabled).toBe(true);
    // la sessione è ruotata: il nuovo token anti-CSRF è stato riletto (altrimenti la disattivazione darebbe 403)
    expect(mockAuthState.session()!.csrf).not.toBe(afterChange);

    await user.click(screen.getByRole('button', { name: 'Disattiva il secondo fattore' }));
    await user.click(screen.getByRole('button', { name: /Usa un codice di recupero/ }));
    await user.type(screen.getByLabelText('Password', { selector: 'input' }), 'il mio orto in collina');
    await user.type(screen.getByLabelText('Codice di recupero'), recovery.toLowerCase());
    await user.click(screen.getByRole('button', { name: 'Disattiva il secondo fattore' }));
    expect(await screen.findByText(/Secondo fattore disattivato\./)).toBeInTheDocument();
    expect(mockAuthState.account(CHIARA_ID)!.mfaEnabled).toBe(false);
  });

  it('per CAIO, Compliance e amministratori il secondo fattore è obbligatorio: niente «Disattiva»', async () => {
    strict();
    const { user } = renderApp('/il-mio-accesso');
    await signInFranco(user);
    expect(await screen.findByText(/Per il tuo ruolo è obbligatorio/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Disattiva il secondo fattore' })).not.toBeInTheDocument();
  });
});

describe('Allineamento al backend vero (auth-0.1.1)', () => {
  it('Franco (CAIO e amministratore) al primo accesso deve attivare il secondo fattore', async () => {
    strict();
    const { user } = renderApp('/accedi');
    await signIn(user, FRANCO);
    expect(await screen.findByRole('heading', { level: 1, name: 'Attiva il secondo fattore' })).toBeInTheDocument();
  });

  it('la lunghezza massima arriva da /auth/config e si controlla prima di inviare', async () => {
    strict();
    const { user } = renderApp('/password/imposta/invito-valido');
    expect(await screen.findByText(/al massimo 128/)).toBeInTheDocument();
    const long = 'una frase molto lunga '.repeat(7);
    await user.click(screen.getByLabelText('Nuova password'));
    await user.paste(long);
    await user.click(screen.getByLabelText('Scrivila di nuovo'));
    await user.paste(long);
    await user.click(screen.getByRole('button', { name: 'Salva la password' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('al massimo 128 caratteri');
  });

  it('modalità dimostrativa: entrando con la password l’utente demo non parte più; uscendo torna la demo', async () => {
    const seen: { path: string; demo: string | null; csrf: string | null }[] = [];
    let signedIn = false;
    server.events.on('request:start', ({ request }) => {
      seen.push({ path: new URL(request.url).pathname, demo: request.headers.get('X-Demo-User'), csrf: request.headers.get('X-CSRF-Token') });
    });
    const { user } = renderApp('/');
    expect(await screen.findByLabelText('Utente demo')).toBeInTheDocument();
    await openFootMenu(user);
    await user.click(screen.getByRole('link', { name: 'Accedi con il tuo account' }));
    await signIn(user, CHIARA);
    expect(await screen.findByText('Chiara Bassi', { selector: '.user-card__name' })).toBeInTheDocument();
    signedIn = true;
    // le chiamate dell'accesso non portano mai l'utente demo, e nessuna richiesta porta le due identità
    expect(seen.filter((r) => r.path.includes('/auth/')).every((r) => r.demo === null)).toBe(true);
    expect(seen.every((r) => !(r.demo && r.csrf))).toBe(true);
    const sinceLogin = seen.length;
    await signOutFromMenu(user);
    expect(await screen.findByText(/Sei uscito/)).toBeInTheDocument();
    await user.click(screen.getByText(/Solo per provare/));
    await user.click(screen.getByRole('button', { name: 'Entra come questa persona' }));
    expect(await screen.findByLabelText('Utente demo')).toBeInTheDocument();
    await waitFor(() => expect(seen.slice(sinceLogin).some((r) => r.path === '/api/v1/me' && r.demo)).toBe(true));
    expect(seen.every((r) => !(r.demo && r.csrf))).toBe(true);
    expect(signedIn).toBe(true);
    server.events.removeAllListeners();
  });

  it('«Utenti e accessi» con l’utente demo: 403 dal server, nessuna voce nel menu', async () => {
    renderApp('/');
    expect(await screen.findByLabelText('Utente demo')).toBeInTheDocument();
    expect(within(await fullMenu()).queryByRole('link', { name: 'Utenti e accessi' })).not.toBeInTheDocument();
    const r = await fetch('http://localhost/api/v1/users', { headers: { 'X-Demo-User': U.franco } });
    expect(r.status).toBe(403);
  });
});

describe('auth-0.1.3: conferma dell’identità per le azioni forti', () => {
  /** Conta le richieste per percorso (metodo POST). */
  function countPosts() {
    const seen: string[] = [];
    server.events.on('request:start', ({ request }) => {
      if (request.method === 'POST') seen.push(new URL(request.url).pathname);
    });
    return (path: string) => seen.filter((p) => p === `/api/v1${path}`).length;
  }

  it('403 REAUTH_REQUIRED: la finestra chiede password e codice, la password sbagliata non perde la conferma sotto, poi l’azione riparte da sola', async () => {
    strict();
    const posts = countPosts();
    const { user } = renderApp('/');
    await signInFranco(user);
    await user.click(await findMenuLink('Utenti e accessi'));
    // più di 5 minuti dopo l'accesso (lato server): la sessione nel browser crede ancora di essere recente
    mockAuthState.expireRecentAuth();
    await user.click(await screen.findByRole('button', { name: 'Disattiva Elena Marchi' }));
    const confirm = screen.getByRole('dialog', { name: 'Disattivare Elena Marchi?' });
    await user.click(within(confirm).getByRole('checkbox', { name: /Ho capito che cosa resta scoperto/ }));
    await user.click(within(confirm).getByRole('button', { name: 'Disattiva' }));

    const reauth = await screen.findByRole('dialog', { name: 'Conferma la tua identità' });
    expect(reauth).toHaveTextContent('l’azione parte da sola');
    // Franco ha il secondo fattore attivo: servono password e codice
    expect(within(reauth).getByLabelText('Codice a 6 cifre dell’app')).toBeInTheDocument();
    expect(mockAuthState.account('20000000-0000-4000-8000-000000000008')!.status).toBe('active');

    await user.type(within(reauth).getByLabelText('La tua password'), 'sbagliata-davvero');
    await user.type(within(reauth).getByLabelText('Codice a 6 cifre dell’app'), MOCK_TOTP);
    await user.click(within(reauth).getByRole('button', { name: 'Conferma e continua' }));
    expect(await within(reauth).findByText('La password non è corretta: riprova.')).toBeInTheDocument();
    // la conferma sotto resta aperta, con quello che c'era
    expect(screen.getByRole('dialog', { name: 'Disattivare Elena Marchi?' })).toBeInTheDocument();
    expect(posts('/users/20000000-0000-4000-8000-000000000008/disable')).toBe(1);

    await user.type(within(reauth).getByLabelText('La tua password'), MOCK_PASSWORD);
    await user.click(within(reauth).getByRole('button', { name: 'Conferma e continua' }));
    expect(await screen.findByText(/Elena Marchi è disattivato/)).toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: 'Conferma la tua identità' })).not.toBeInTheDocument();
    expect(mockAuthState.account('20000000-0000-4000-8000-000000000008')!.status).toBe('disabled');
    // la stessa richiesta ripetuta una volta sola dopo la conferma
    expect(posts('/users/20000000-0000-4000-8000-000000000008/disable')).toBe(2);
    expect(posts('/auth/reauthenticate')).toBe(2);

    // per i 5 minuti successivi nessuna nuova richiesta di conferma
    await user.click(await screen.findByRole('button', { name: 'Riattiva Elena Marchi' }));
    await user.click(within(screen.getByRole('dialog', { name: 'Riattivare Elena Marchi?' })).getByRole('button', { name: 'Riattiva' }));
    expect(await screen.findByText(/L’account di Elena Marchi è di nuovo attivo/)).toBeInTheDocument();
    expect(posts('/auth/reauthenticate')).toBe(2);
    server.events.removeAllListeners();
  });

  it('Annulla: l’azione non parte e lo si dice; con la conferma già scaduta la finestra si apre prima di inviare (recentAuthUntil)', async () => {
    strict();
    const posts = countPosts();
    const { user } = renderApp('/');
    await signInFranco(user);
    await user.click(await findMenuLink('Utenti e accessi'));
    mockAuthState.expireRecentAuth();
    await user.click(await screen.findByRole('button', { name: 'Invia invito a Sara Vitale' }));
    const reauth = await screen.findByRole('dialog', { name: 'Conferma la tua identità' });
    await user.type(within(reauth).getByLabelText('La tua password'), 'scritta a metà');
    await user.click(within(reauth).getByRole('button', { name: 'Annulla' }));
    expect(await screen.findByText(/Azione annullata: non è cambiato nulla/)).toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: 'Invito per Sara Vitale' })).not.toBeInTheDocument();
    expect(posts('/users/20000000-0000-4000-8000-000000000005/invite')).toBe(1);

    // il client sa che la conferma è scaduta: la chiede subito, senza un altro 403
    await user.click(screen.getByRole('button', { name: 'Invia invito a Sara Vitale' }));
    const again = await screen.findByRole('dialog', { name: 'Conferma la tua identità' });
    expect(posts('/users/20000000-0000-4000-8000-000000000005/invite')).toBe(1);
    // Esc chiude solo la finestra in cima
    await user.keyboard('{Escape}');
    await waitFor(() => expect(again).not.toBeInTheDocument());
    await user.click(screen.getByRole('button', { name: 'Invia invito a Sara Vitale' }));
    const third = await screen.findByRole('dialog', { name: 'Conferma la tua identità' });
    await user.type(within(third).getByLabelText('La tua password'), MOCK_PASSWORD);
    await user.type(within(third).getByLabelText('Codice a 6 cifre dell’app'), MOCK_TOTP);
    await user.click(within(third).getByRole('button', { name: 'Conferma e continua' }));
    expect(await screen.findByRole('dialog', { name: 'Invito per Sara Vitale' })).toBeInTheDocument();
    expect(posts('/users/20000000-0000-4000-8000-000000000005/invite')).toBe(2);
    server.events.removeAllListeners();
  });

  it('409 CANNOT_INVITE_SELF: messaggio comprensibile', async () => {
    strict();
    server.use(
      http.post('*/api/v1/users/:id/invite', () =>
        HttpResponse.json({ error: { code: 'CANNOT_INVITE_SELF', message: 'Cannot invite self', details: {} } }, { status: 409 }),
      ),
    );
    const { user } = renderApp('/');
    await signInFranco(user);
    await user.click(await findMenuLink('Utenti e accessi'));
    await user.click(await screen.findByRole('button', { name: 'Collegamento per una nuova password a Chiara Bassi' }));
    expect(await screen.findByText(/Non puoi generare un collegamento per il tuo stesso account/)).toHaveTextContent('«Il mio accesso»');
  });

  it('il mock rifiuta l’invito a sé stesso con 409 CANNOT_INVITE_SELF', async () => {
    strict();
    const { user } = renderApp('/');
    await signInFranco(user);
    const r = await fetch(`http://localhost/api/v1/users/${U.franco}/invite`, { method: 'POST', headers: { 'X-CSRF-Token': mockAuthState.session()!.csrf } });
    expect(r.status).toBe(409);
    expect((await r.json()).error.code).toBe('CANNOT_INVITE_SELF');
  });
});

describe('auth-0.1.3: esci da tutti i dispositivi', () => {
  it('spiegato in una riga, con conferma; se serve chiede la password (senza codice per chi non ha il secondo fattore); la sessione ruota e si resta dentro', async () => {
    strict();
    const { user } = renderApp('/il-mio-accesso');
    await signIn(user, CHIARA);
    expect(await screen.findByRole('heading', { level: 1, name: 'Il mio accesso' })).toBeInTheDocument();
    expect(screen.getByText(/Hai lasciato l’account aperto altrove\?/)).toBeInTheDocument();

    // appena entrata: nessuna conferma dell'identità
    await user.click(screen.getByRole('button', { name: 'Esci da tutti i dispositivi' }));
    let dialog = screen.getByRole('dialog', { name: 'Uscire da tutti gli altri dispositivi?' });
    expect(dialog).toHaveTextContent('Qui resti collegato');
    const before = mockAuthState.session()!.csrf;
    await user.click(within(dialog).getByRole('button', { name: 'Esci dagli altri dispositivi' }));
    expect(await screen.findByText(/abbiamo chiuso 2 sessioni su altri dispositivi/)).toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: 'Conferma la tua identità' })).not.toBeInTheDocument();
    expect(mockAuthState.session()!.csrf).not.toBe(before);

    // più tardi: prima la conferma (solo password), poi l'uscita; il token nuovo è stato riletto
    mockAuthState.expireRecentAuth();
    await user.click(screen.getByRole('button', { name: 'Esci da tutti i dispositivi' }));
    dialog = screen.getByRole('dialog', { name: 'Uscire da tutti gli altri dispositivi?' });
    await user.click(within(dialog).getByRole('button', { name: 'Esci dagli altri dispositivi' }));
    const reauth = await screen.findByRole('dialog', { name: 'Conferma la tua identità' });
    expect(within(reauth).queryByLabelText('Codice a 6 cifre dell’app')).not.toBeInTheDocument();
    await user.type(within(reauth).getByLabelText('La tua password'), MOCK_PASSWORD);
    await user.click(within(reauth).getByRole('button', { name: 'Conferma e continua' }));
    expect(await screen.findByText(/non c’erano altre sessioni aperte/)).toBeInTheDocument();
    expect(screen.getByText('Chiara Bassi', { selector: '.user-card__name' })).toBeInTheDocument();
  });

  it('annullando la conferma dell’identità non si chiude nessuna sessione', async () => {
    strict();
    const { user } = renderApp('/il-mio-accesso');
    await signIn(user, CHIARA);
    await screen.findByRole('heading', { level: 1, name: 'Il mio accesso' });
    mockAuthState.expireRecentAuth();
    await user.click(screen.getByRole('button', { name: 'Esci da tutti i dispositivi' }));
    const dialog = screen.getByRole('dialog', { name: 'Uscire da tutti gli altri dispositivi?' });
    await user.click(within(dialog).getByRole('button', { name: 'Esci dagli altri dispositivi' }));
    const reauth = await screen.findByRole('dialog', { name: 'Conferma la tua identità' });
    await user.click(within(reauth).getByRole('button', { name: 'Annulla' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('non abbiamo chiuso nessuna sessione');
    expect(mockAuth.otherSessions).toBe(2);
  });
});

describe('auth-0.1.3: attesa del login in coda', () => {
  it('il pulsante dice che sta verificando e spiega l’attesa (fino a una ventina di secondi), senza timeout del client', async () => {
    strict();
    mockAuth.loginDelayMs = 4000;
    const { user } = renderApp('/accedi');
    await signIn(user, CHIARA);
    expect(screen.getByRole('button', { name: /Sto entrando/ })).toBeDisabled();
    expect(await screen.findByRole('button', { name: /Sto verificando/ }, { timeout: 4000 })).toBeDisabled();
    expect(screen.getByText(/fino a una\s+ventina di secondi/)).toBeInTheDocument();
    expect(await screen.findByText('Chiara Bassi', { selector: '.user-card__name' }, { timeout: 5000 })).toBeInTheDocument();
  });

  it('coda piena (429 senza corpo, solo Retry-After): pausa con conto alla rovescia', async () => {
    strict();
    server.use(http.post('*/api/v1/auth/login', () => new HttpResponse(null, { status: 429, headers: { 'Retry-After': '42' } }), { once: true }));
    const { user } = renderApp('/accedi');
    await signIn(user, CHIARA);
    expect(await screen.findByText(/troppi accessi insieme da questa rete/)).toBeInTheDocument();
    expect(screen.getByText(/^0:4\d$/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Accedi' })).toBeDisabled();
  });
});
