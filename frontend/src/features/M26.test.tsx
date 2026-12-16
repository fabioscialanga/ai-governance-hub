import { describe, expect, it } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import type { UserEvent } from '@testing-library/user-event';
import { MOCK_PASSWORD, MOCK_TOTP, mockAuth, mockAuthState, mockEmail } from '../mocks/auth';
import { keyState, mockAdminSettings } from '../mocks/adminState';
import { U, USERS, userById } from '../mocks/data';
import { renderApp } from '../test/render';
import { findMenuLink } from '../test/menu';
import { ApiError, setCsrfToken } from '../api/client';
import { fetchAssistantKey, fetchMailSettings, saveAssistantKey, saveMailSettings, testMailSettings } from '../api/adminSettings';
import { fetchSession, login, logout, verifyMfa } from '../api/auth';
import { ACCESS_ADMIN_PAGES, isVisible, NAV_GROUPS } from '../routes';

/** Una chiave finta: non è di nessun fornitore. */
const KEY = 'sk-ant-fake-0123456789abcdef';
const PW = 'password-della-posta-finta';

async function signIn(user: UserEvent, userId: string) {
  mockAuth.demoMode = false;
  mockAuthState.account(userId)!.mfaEnabled = true;
  await user.type(await screen.findByLabelText('E-mail di lavoro'), mockEmail(userId));
  await user.type(screen.getByLabelText('Password'), MOCK_PASSWORD);
  await user.click(screen.getByRole('button', { name: 'Accedi' }));
  await user.type(await screen.findByLabelText('Codice a 6 cifre'), MOCK_TOTP);
  await screen.findByText(USERS.find((u) => u.id === userId)!.name, { selector: '.user-card__name' });
}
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
/** Entra come amministratore (Franco, con sessione vera) e apre la pagina. */
async function openAs(path: string) {
  const r = renderApp(path);
  // secondo ingresso nello stesso test: la sessione c'è già e non si rifà l'accesso
  if (mockAuthState.session()) await screen.findByText(USERS.find((u) => u.id === U.franco)!.name, { selector: '.user-card__name' });
  else await signIn(r.user, U.franco);
  return r;
}
const keyField = () => screen.getByLabelText('Chiave dell’assistente') as HTMLInputElement;
/** Tutto ciò che il browser tiene: DOM, archivi, cache delle richieste. Una chiave scritta non deve comparire. */
function everything(client: { getQueryCache(): { getAll(): { state: { data: unknown } }[] } }) {
  return [document.documentElement.outerHTML, JSON.stringify({ ...window.localStorage }), JSON.stringify({ ...window.sessionStorage }), JSON.stringify(client.getQueryCache().getAll().map((q) => q.state.data)), window.location.href].join('\n');
}

describe('M26 · chi vede «Configurazione»', () => {
  it('il menu: solo con la sessione vera dell’amministratore; per CAIO, Compliance e vertice la voce non c’è', () => {
    const item = NAV_GROUPS.flatMap((g) => g.items).find((i) => i.to === '/configurazione')!;
    expect(item.label).toBe('Configurazione');
    expect(isVisible(item, new Set(), 'caio', false)).toBe(false);
    expect(isVisible(item, new Set(), 'compliance', false)).toBe(false);
    expect(isVisible(item, new Set(), 'board', false)).toBe(false);
    expect(isVisible(item, new Set(), 'caio', true)).toBe(true);
    // chi amministra solo gli accessi la vede (è fra le sue poche pagine)
    expect(ACCESS_ADMIN_PAGES).toContain('/configurazione');
    expect(isVisible(item, new Set(), 'access_admin', true)).toBe(true);
  });

  it('con l’accesso dimostrativo (nessuna sessione) il CAIO non ha la voce nel menu', async () => {
    renderApp('/');
    await screen.findByRole('heading', { level: 1, name: 'Dashboard' });
    expect(screen.queryByRole('link', { name: 'Configurazione' })).not.toBeInTheDocument();
  });

  it('Compliance che apre l’indirizzo a mano: parole semplici, nessuna impostazione', async () => {
    const a = renderApp('/configurazione/posta', U.laura);
    expect(await screen.findByText('Queste impostazioni le vede solo chi amministra l’installazione.')).toBeInTheDocument();
    expect(screen.queryByLabelText('Server di posta')).not.toBeInTheDocument();
    a.unmount();
    renderApp('/configurazione/assistente', U.laura);
    expect((await screen.findAllByText('Queste impostazioni le vede solo chi amministra l’installazione.')).length).toBeGreaterThan(0);
    expect(screen.queryByLabelText('Chiave dell’assistente')).not.toBeInTheDocument();
  });

  it('l’amministratore apre «Configurazione» dal menu e vede le due schede', async () => {
    const { user } = renderApp('/');
    await signIn(user, U.franco);
    await user.click(await findMenuLink('Configurazione'));
    await screen.findByRole('heading', { level: 1, name: 'Assistente del Wizard: la chiave' });
    const tabs = screen.getByRole('navigation', { name: 'Configurazione' });
    expect(within(tabs).getByRole('link', { name: 'Assistente del Wizard' })).toHaveAttribute('aria-current', 'page');
    await user.click(within(tabs).getByRole('link', { name: 'Posta in uscita' }));
    await screen.findByRole('heading', { level: 1, name: 'Posta in uscita' });
  });
});

describe('M26 · chiave dell’assistente del Wizard', () => {
  it('stato in grande: con la chiave del server dice che l’assistente è acceso; senza nessuna chiave, spento', async () => {
    const { unmount } = await openAs('/configurazione/assistente');
    expect(await screen.findByText('Assistente acceso — usa la chiave del server.')).toBeInTheDocument();
    unmount();
    mockAdminSettings.serverKey = false;
    await openAs('/configurazione/assistente');
    expect(await screen.findByText('Assistente spento: il Wizard lavora in forma guidata.')).toBeInTheDocument();
    expect(screen.getByText(/È facoltativo\. Senza assistente il Wizard funziona lo stesso/)).toBeInTheDocument();
    expect(screen.getByText(/a pagamento presso il fornitore del modello/)).toBeInTheDocument();
  });

  it('salva la chiave: campo svuotato, messaggio chiaro, nessuna chiave in pagina, archivi o cache', async () => {
    const { user, client } = await openAs('/configurazione/assistente');
    await screen.findByRole('heading', { level: 1, name: 'Assistente del Wizard: la chiave' });
    const f = keyField();
    expect(f).toHaveAttribute('type', 'password');
    expect(f).toHaveAttribute('autocomplete', 'off');
    expect(screen.getByRole('button', { name: 'Salva la chiave' })).toBeDisabled();
    await user.type(f, KEY);
    await user.click(screen.getByRole('button', { name: 'Salva la chiave' }));
    expect(await screen.findByText('Chiave salvata. Per sicurezza non si può rileggere: puoi solo sostituirla o toglierla.')).toBeInTheDocument();
    expect(keyField().value).toBe('');
    expect(await screen.findByText('Assistente acceso — usa la chiave di questa organizzazione.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sostituisci la chiave' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Togli la chiave' })).toBeInTheDocument();
    expect(screen.queryByText(/sk-ant-fake/)).not.toBeInTheDocument();
    expect(everything(client)).not.toContain('sk-ant-fake');
    expect(everything(client)).not.toContain('0123456789abcdef');
    // nemmeno il server finto la rimanda
    expect(JSON.stringify(await fetchAssistantKey())).not.toContain('sk-ant');
  });

  it('una chiave che non inizia come le altre è salvata, con un avviso da ricontrollare', async () => {
    const { user } = await openAs('/configurazione/assistente');
    await user.type(await screen.findByLabelText('Chiave dell’assistente'), 'chiave-finta-senza-prefisso-1234');
    await user.click(screen.getByRole('button', { name: 'Salva la chiave' }));
    expect(await screen.findByText(/non inizia come le chiavi di questo fornitore/)).toBeInTheDocument();
    expect(screen.getByText('Assistente acceso — usa la chiave di questa organizzazione.')).toBeInTheDocument();
  });

  it('errori in parole semplici, accanto al campo, e il campo si svuota comunque', async () => {
    const { user } = await openAs('/configurazione/assistente');
    await user.type(await screen.findByLabelText('Chiave dell’assistente'), 'chiave con spazi dentro');
    await user.click(screen.getByRole('button', { name: 'Salva la chiave' }));
    expect(await screen.findByText('Nella chiave ci sono spazi o ritorni a capo: incollala di nuovo senza.')).toBeInTheDocument();
    expect(keyField().value).toBe('');
    expect(keyField()).toHaveAttribute('aria-invalid', 'true');
    expect(screen.queryByText(/chiave con spazi/)).not.toBeInTheDocument();
  });

  it('manca la chiave di cifratura del server: pulsante spento e la frase con la sezione 7', async () => {
    mockAdminSettings.canStore = false;
    await openAs('/configurazione/assistente');
    expect(await screen.findByText('Manca la chiave di cifratura sul server: chiedi a chi l’ha installato (guida di installazione, sezione 7).')).toBeInTheDocument();
    expect(keyField()).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Salva la chiave' })).toBeDisabled();
  });

  it('togliere la chiave chiede conferma; poi torna la chiave del server', async () => {
    const { user } = await openAs('/configurazione/assistente');
    await user.type(await screen.findByLabelText('Chiave dell’assistente'), KEY);
    await user.click(screen.getByRole('button', { name: 'Salva la chiave' }));
    await screen.findByText('Assistente acceso — usa la chiave di questa organizzazione.');
    await user.click(screen.getByRole('button', { name: 'Togli la chiave' }));
    const ask = screen.getByRole('group', { name: 'Togli la chiave' });
    await user.click(within(ask).getByRole('button', { name: 'No, lascia com’è' }));
    expect(screen.queryByRole('group', { name: 'Togli la chiave' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Togli la chiave' }));
    await user.click(within(screen.getByRole('group', { name: 'Togli la chiave' })).getByRole('button', { name: 'Sì, togli' }));
    expect(await screen.findByText('Chiave tolta.')).toBeInTheDocument();
    expect(await screen.findByText('Assistente acceso — usa la chiave del server.')).toBeInTheDocument();
  });

  it('con una chiave salvata che non si apre più si dice di incollarla di nuovo (e intanto vale quella del server)', async () => {
    const k = keyState(userById(U.franco)!.tenantId);
    k.organizationKey = true;
    k.unreadable = true;
    const { user } = await openAs('/configurazione/assistente');
    expect(await screen.findByText('La chiave salvata non si può più usare: incollala di nuovo.')).toBeInTheDocument();
    expect(screen.getByText('Assistente acceso — usa la chiave del server.')).toBeInTheDocument();
    await user.type(keyField(), KEY);
    await user.click(screen.getByRole('button', { name: 'Sostituisci la chiave' }));
    expect(await screen.findByText('Assistente acceso — usa la chiave di questa organizzazione.')).toBeInTheDocument();
    expect(screen.queryByText('La chiave salvata non si può più usare: incollala di nuovo.')).not.toBeInTheDocument();
  });

  it('con la sola intestazione dimostrativa (nessuna sessione) si può guardare ma non cambiare', async () => {
    const { user } = renderApp('/configurazione/assistente');
    await user.type(await screen.findByLabelText('Chiave dell’assistente'), KEY);
    await user.click(screen.getByRole('button', { name: 'Salva la chiave' }));
    expect(await screen.findByText('In modalità dimostrativa non si può cambiare.')).toBeInTheDocument();
    expect(keyField().value).toBe('');
  });

  it('con la conferma dell’identità scaduta la finestra si apre e poi il salvataggio riparte da solo', async () => {
    const { user } = await openAs('/configurazione/assistente');
    await user.type(await screen.findByLabelText('Chiave dell’assistente'), KEY);
    mockAuthState.expireRecentAuth();
    await user.click(screen.getByRole('button', { name: 'Salva la chiave' }));
    const reauth = await screen.findByRole('dialog', { name: 'Conferma la tua identità' });
    await user.type(within(reauth).getByLabelText('La tua password'), MOCK_PASSWORD);
    await user.type(within(reauth).getByLabelText('Codice a 6 cifre dell’app'), MOCK_TOTP);
    await user.click(within(reauth).getByRole('button', { name: 'Conferma e continua' }));
    expect(await screen.findByText('Chiave salvata. Per sicurezza non si può rileggere: puoi solo sostituirla o toglierla.')).toBeInTheDocument();
  });

  it('il server finto rifiuta ogni corpo diverso da { apiKey } e non risponde mai con la chiave', async () => {
    await apiSignIn(U.franco);
    const r = await saveAssistantKey(KEY);
    expect(r.organizationKey).toBe(true);
    expect(r.warning).toBeNull();
    expect(JSON.stringify(r)).not.toContain('sk-ant');
    await expect(saveAssistantKey('troppo corta')).rejects.toBeInstanceOf(ApiError);
    await apiSignOut();
  });
});

describe('M26 · posta in uscita', () => {
  it('spenta: lo dice, con gli aiuti sotto ogni campo e la porta scelta fra quelle ammesse', async () => {
    await openAs('/configurazione/posta');
    expect(await screen.findByText('Posta in uscita spenta: l’applicazione non manda e-mail.')).toBeInTheDocument();
    const port = screen.getByLabelText('Porta') as HTMLSelectElement;
    expect([...port.options].map((o) => o.value)).toEqual(['25', '465', '587', '2525']);
    expect(port.value).toBe('587');
    expect(screen.getByText('Il nome che ti ha dato chi gestisce la posta, per esempio smtp.tuaazienda.it.')).toBeInTheDocument();
    expect(screen.getByLabelText('Password')).toHaveAttribute('type', 'password');
    expect(screen.getByLabelText('Password')).toHaveAttribute('autocomplete', 'off');
    // senza posta salvata la prova non si può fare
    expect(screen.getByRole('button', { name: 'Manda una prova' })).toBeDisabled();
  });

  it('dice che cosa parte leggendo i campi: a mano senza posta, dal server, dall’organizzazione, a mano con la doppia conferma', async () => {
    const SENZA = 'Senza posta, inviti e reimpostazioni della password si consegnano a mano.';
    const SERVER = 'Inviti e reimpostazioni della password partono per e-mail dalla posta del server.';
    const ORG = 'Inviti e reimpostazioni della password partono per e-mail dalla posta dell’organizzazione.';
    const MANO = /Con la doppia conferma accesa, la posta dell’organizzazione non porta i collegamenti/;
    const a = await openAs('/configurazione/posta');
    expect(await screen.findByText(SENZA)).toBeInTheDocument();
    expect((await fetchMailSettings()).accessLinksSource).toBe('none');
    a.unmount();
    mockAdminSettings.serverMail = true;
    const b = await openAs('/configurazione/posta');
    expect(await screen.findByText(SERVER)).toBeInTheDocument();
    expect(screen.getByText('Posta in uscita accesa — usa la posta del server.')).toBeInTheDocument();
    b.unmount();
    mockAdminSettings.serverMail = false;
    await saveMailSettings({ host: 'smtp.alfa.example', port: 587, security: 'starttls', from: 'g@alfa.example' });
    let v = await fetchMailSettings();
    expect([v.accessLinksByEmail, v.accessLinksSource]).toEqual([true, 'organization']);
    const c = await openAs('/configurazione/posta');
    expect(await screen.findByText(ORG)).toBeInTheDocument();
    c.unmount();
    mockAuthState.setStrict(true);
    v = await fetchMailSettings();
    expect([v.accessLinksByEmail, v.accessLinksSource]).toEqual([false, 'none']);
    await openAs('/configurazione/posta');
    expect(await screen.findByText(MANO)).toBeInTheDocument();
  });

  async function fill(user: UserEvent, over: { host?: string; from?: string; username?: string; password?: string } = {}) {
    await user.type(await screen.findByLabelText('Server di posta'), over.host ?? 'smtp.alfa.example');
    if (over.username) await user.type(screen.getByLabelText('Nome utente'), over.username);
    if (over.password) await user.type(screen.getByLabelText('Password'), over.password);
    await user.type(screen.getByLabelText('Indirizzo da cui partono le e-mail'), over.from ?? 'governance@alfa.example');
  }

  it('salva: password svuotata e mai mostrata, nessuna password in pagina o in cache; «lascia vuoto per non cambiarla»', async () => {
    const { user, client } = await openAs('/configurazione/posta');
    await fill(user, { username: 'invii@alfa.example', password: PW });
    await user.click(screen.getByRole('button', { name: 'Salva la posta' }));
    expect(await screen.findByText(/Impostazioni salvate\. Per sicurezza la password non si può rileggere/)).toBeInTheDocument();
    expect(screen.getByText('Posta in uscita accesa — usa la posta di questa organizzazione.')).toBeInTheDocument();
    expect((screen.getByLabelText('Password') as HTMLInputElement).value).toBe('');
    expect(screen.getByText('Password salvata — lascia vuoto per non cambiarla.')).toBeInTheDocument();
    expect((screen.getByLabelText('Server di posta') as HTMLInputElement).value).toBe('smtp.alfa.example');
    expect(everything(client)).not.toContain(PW);
    // senza cambiare server, porta e utente la password resta com'è
    await user.click(screen.getByRole('button', { name: 'Salva le modifiche' }));
    await waitFor(() => expect(screen.getByText(/Impostazioni salvate/)).toBeInTheDocument());
    expect(screen.getByText('Password salvata — lascia vuoto per non cambiarla.')).toBeInTheDocument();
    expect(JSON.stringify(await fetchMailSettings())).not.toContain(PW);
  });

  it('cambiando server serve di nuovo la password: errore accanto al campo giusto', async () => {
    const { user } = await openAs('/configurazione/posta');
    await fill(user, { username: 'invii@alfa.example', password: PW });
    await user.click(screen.getByRole('button', { name: 'Salva la posta' }));
    await screen.findByText(/Impostazioni salvate/);
    const host = screen.getByLabelText('Server di posta');
    await user.clear(host);
    await user.type(host, 'altro.alfa.example');
    await user.click(screen.getByRole('button', { name: 'Salva le modifiche' }));
    const err = await screen.findByText('Hai cambiato server, porta o utente: scrivi di nuovo la password.');
    expect(screen.getByLabelText('Password')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByLabelText('Password').getAttribute('aria-describedby')).toContain(err.id);
  });

  it('errori dal server accanto al campo giusto: server fatto di numeri, indirizzo con nome', async () => {
    const { user } = await openAs('/configurazione/posta');
    await fill(user, { host: '203.0.113.5', from: 'Governance <g@alfa.example>' });
    await user.click(screen.getByRole('button', { name: 'Salva la posta' }));
    const hostErr = await screen.findByText(/Scrivi il nome del server di posta/);
    expect(screen.getByLabelText('Server di posta')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByLabelText('Server di posta').getAttribute('aria-describedby')).toContain(hostErr.id);
    const host = screen.getByLabelText('Server di posta');
    await user.clear(host);
    await user.type(host, 'smtp.alfa.example');
    await user.click(screen.getByRole('button', { name: 'Salva la posta' }));
    const fromErr = await screen.findByText(/Scrivi un indirizzo e-mail semplice, per esempio/);
    expect(screen.getByLabelText('Indirizzo da cui partono le e-mail').getAttribute('aria-describedby')).toContain(fromErr.id);
    expect(screen.queryByText(/Impostazioni salvate/)).not.toBeInTheDocument();
  });

  it('campi vuoti: lo dice prima di inviare, senza chiamare il server', async () => {
    const { user } = await openAs('/configurazione/posta');
    await screen.findByLabelText('Server di posta');
    await user.click(screen.getByRole('button', { name: 'Salva la posta' }));
    expect(await screen.findByText(/Scrivi il nome del server di posta/)).toBeInTheDocument();
    expect(screen.getByText(/Scrivi un indirizzo e-mail semplice, per esempio/)).toBeInTheDocument();
    expect((await fetchMailSettings()).host).toBeNull();
  });

  it('«Manda una prova»: dice a chi arriva, mostra l’esito riuscito e poi anche l’ultima prova', async () => {
    const { user } = await openAs('/configurazione/posta');
    await fill(user);
    await user.click(screen.getByRole('button', { name: 'Salva la posta' }));
    await screen.findByText(/Impostazioni salvate/);
    expect(screen.getByText(new RegExp(`La prova arriva solo al tuo indirizzo: ${mockEmail(U.franco).replace('.', '\\.')}`))).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Manda una prova' }));
    expect(await screen.findByText(/Prova riuscita: ho mandato un messaggio a franco\.serra@alfa\.example/)).toBeInTheDocument();
    expect((await fetchMailSettings()).lastTest?.ok).toBe(true);
  });

  it('prova fallita: dice che cosa non va in parole semplici, mai il testo del server; e si vede come «ultima prova»', async () => {
    const { user, unmount } = await openAs('/configurazione/posta');
    await fill(user, { host: 'fallisce.alfa.example' });
    await user.click(screen.getByRole('button', { name: 'Salva la posta' }));
    await screen.findByText(/Impostazioni salvate/);
    await user.click(screen.getByRole('button', { name: 'Manda una prova' }));
    expect(await screen.findByText('Prova non riuscita: il server non ha accettato il nome utente o la password.')).toBeInTheDocument();
    expect(screen.queryByText(/EAUTH/)).not.toBeInTheDocument();
    unmount();
    // riaprendo la pagina l'ultima prova c'è ancora
    await openAs('/configurazione/posta');
    expect(await screen.findByText(/Ultima prova: non riuscita il .* — il server non ha accettato il nome utente o la password\./)).toBeInTheDocument();
  });

  it('troppe prove: 429 con il limite detto in parole', async () => {
    const { user } = await openAs('/configurazione/posta');
    await fill(user);
    await user.click(screen.getByRole('button', { name: 'Salva la posta' }));
    await screen.findByText(/Impostazioni salvate/);
    mockAdminSettings.testLimit = 1;
    await user.click(screen.getByRole('button', { name: 'Manda una prova' }));
    await screen.findByText(/Prova riuscita/);
    await user.click(screen.getByRole('button', { name: 'Manda una prova' }));
    expect(await screen.findByText('Troppi tentativi ravvicinati: ne sono ammessi 1 ogni 10 minuti. Riprova fra qualche minuto.')).toBeInTheDocument();
  });

  it('togliere la posta chiede conferma e la riporta a spenta', async () => {
    const { user } = await openAs('/configurazione/posta');
    await fill(user);
    await user.click(screen.getByRole('button', { name: 'Salva la posta' }));
    await screen.findByText(/Impostazioni salvate/);
    await user.click(screen.getByRole('button', { name: 'Togli la posta dell’organizzazione' }));
    await user.click(within(screen.getByRole('group', { name: 'Togli la posta dell’organizzazione' })).getByRole('button', { name: 'Sì, togli' }));
    expect(await screen.findByText('Posta dell’organizzazione tolta.')).toBeInTheDocument();
    expect(screen.getByText('Posta in uscita spenta: l’applicazione non manda e-mail.')).toBeInTheDocument();
    expect((screen.getByLabelText('Server di posta') as HTMLInputElement).value).toBe('');
  });

  it('con la sola intestazione dimostrativa: «In modalità dimostrativa non si può cambiare» e la password si svuota', async () => {
    const { user } = renderApp('/configurazione/posta');
    await fill(user, { username: 'invii@alfa.example', password: PW });
    await user.click(screen.getByRole('button', { name: 'Salva la posta' }));
    expect(await screen.findByText('In modalità dimostrativa non si può cambiare.')).toBeInTheDocument();
    expect((screen.getByLabelText('Password') as HTMLInputElement).value).toBe('');
  });

  it('manca la chiave di cifratura: pulsanti spenti e la frase con la sezione 7', async () => {
    mockAdminSettings.canStore = false;
    await openAs('/configurazione/posta');
    expect(await screen.findByText(/Manca la chiave di cifratura sul server/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Salva la posta' })).toBeDisabled();
  });

  it('il server finto risponde ai salvataggi senza mai rimandare la password', async () => {
    await apiSignIn(U.franco);
    const v = await saveMailSettings({ host: 'smtp.alfa.example', port: 587, security: 'starttls', username: 'u@alfa.example', password: PW, from: 'g@alfa.example' });
    expect(v.passwordSet).toBe(true);
    expect(JSON.stringify(v)).not.toContain(PW);
    const t1 = await testMailSettings();
    expect(t1.ok).toBe(true);
    expect(t1.sentTo).toBe(mockEmail(U.franco));
    await expect(saveMailSettings({ host: 'smtp.alfa.example', port: 4444, security: 'starttls', from: 'g@alfa.example' })).rejects.toMatchObject({ details: { field: 'port', reason: 'port_not_allowed' } });
    await apiSignOut();
  });
});

describe('M26 · «Primi passi»: i due passi facoltativi', () => {
  it('per l’amministratore: due voci facoltative, separate dalle obbligatorie, con il collegamento giusto; non contano per il prossimo passo', async () => {
    const { user } = await openAs('/primi-passi');
    const opt = await screen.findByRole('region', { name: 'Facoltativi: quando vuoi' });
    expect(within(opt).getByText('Facoltativo: configura la posta in uscita')).toBeInTheDocument();
    expect(within(opt).getByText('Assistente del Wizard: acceso')).toBeInTheDocument();
    expect(within(opt).getByRole('link', { name: 'Configura la posta' })).toHaveAttribute('href', '/configurazione/posta');
    expect(within(opt).getByRole('link', { name: 'Apri la chiave' })).toHaveAttribute('href', '/configurazione/assistente');
    // le obbligatorie stanno nella lista di controllo e non comprendono le facoltative
    const list = screen.getByRole('region', { name: 'Lista di controllo' });
    expect(within(list).queryByText(/Facoltativo/)).not.toBeInTheDocument();
    expect(within(list).getAllByRole('listitem')).toHaveLength(5);
    expect(screen.getByText('Tutti i primi passi sono fatti: l’organizzazione è avviata.')).toBeInTheDocument();
    // dopo aver configurato la posta il passo diventa «configurata»
    await user.click(within(opt).getByRole('link', { name: 'Configura la posta' }));
    await user.type(await screen.findByLabelText('Server di posta'), 'smtp.alfa.example');
    await user.type(screen.getByLabelText('Indirizzo da cui partono le e-mail'), 'governance@alfa.example');
    await user.click(screen.getByRole('button', { name: 'Salva la posta' }));
    await screen.findByText(/Impostazioni salvate/);
    await user.click(await findMenuLink('Primi passi'));
    expect(await screen.findByText('Posta in uscita: configurata')).toBeInTheDocument();
  });

  it('con l’assistente spento il passo dice come accenderlo', async () => {
    mockAdminSettings.serverKey = false;
    await openAs('/primi-passi');
    expect(await screen.findByText('Assistente del Wizard: spento — per accenderlo incolla la chiave in Configurazione')).toBeInTheDocument();
  });

  it('per gli altri ruoli: nessun passo facoltativo, ma «assistente acceso/spento» fra i dati dell’organizzazione', async () => {
    renderApp('/primi-passi');
    await screen.findByRole('heading', { level: 1, name: 'Primi passi' });
    expect(screen.queryByRole('region', { name: 'Facoltativi: quando vuoi' })).not.toBeInTheDocument();
    expect(await screen.findByText('acceso: aiuta a compilare le schede')).toBeInTheDocument();
  });
});
