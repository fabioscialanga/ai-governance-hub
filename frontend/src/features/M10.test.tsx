import { describe, expect, it } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import type { UserEvent } from '@testing-library/user-event';
import { MOCK_PASSWORD, MOCK_TOTP, mockAuth, mockAuthState } from '../mocks/auth';
import { db, SYS, U, userById, USERS } from '../mocks/data';

const SYS_001 = SYS.sistema001;
import { renderApp } from '../test/render';
import { DSP, VEN, venDb } from '../mocks/vendors';
import { wizardDb } from '../mocks/wizard';
import { afterText } from '../lib/format';
import { shortNameLooksPoor, shortNameOf } from '../lib/shortName';
import { roleChangeConsequences, userAdminError } from './auth/UserDialogs';
import { nudgeErrorText } from '../components/NudgeButton';
import { ApiError } from '../api/client';

const api = (path: string, who: string, init: RequestInit = {}) =>
  fetch(`/api/v1${path}`, { ...init, headers: { 'Content-Type': 'application/json', 'X-Demo-User': who, ...(init.headers ?? {}) } });

/** Un'attività aperta di un'altra persona che il CAIO (Franco) può sollecitare. */
async function nudgeableTask(): Promise<{ id: string; assigneeName: string }> {
  const r = await (await api('/tasks?filter=waiting&limit=50', U.franco)).json();
  const items = (Array.isArray(r) ? r : r.items) as { id: string }[];
  for (const t of items) {
    const d = await (await api(`/tasks/${t.id}`, U.franco)).json();
    if (d.canNudge) return { id: d.id, assigneeName: d.assigneeName };
  }
  throw new Error('nessuna attività sollecitabile nei dati finti');
}

describe('0.10.0 · sollecito (voce 9)', () => {
  it('«Sollecita» nel dettaglio: niente più «puoi scrivergli per sollecitarlo»; dopo: a chi e quando', async () => {
    const t = await nudgeableTask();
    const { user } = renderApp(`/attivita/${t.id}?filtro=waiting`, U.franco);
    // il dettaglio ora è una vista a sé (non più accanto all'elenco): c'è solo il suo «Sollecita»
    await waitFor(() => expect(screen.getAllByRole('button', { name: `Sollecita ${t.assigneeName}` })).toHaveLength(1), { timeout: 5000 });
    const btn = screen.getAllByRole('button', { name: `Sollecita ${t.assigneeName}` }).find((b) => b.closest('.ask'))!;
    expect(btn).toBeTruthy();
    expect(screen.queryByText(/puoi scrivergli per sollecitarlo/)).not.toBeInTheDocument();
    await user.click(btn);
    const dialog = await screen.findByRole('dialog', { name: `Sollecita ${t.assigneeName}` });
    expect(dialog).toHaveTextContent(/riceve subito un avviso con il collegamento a questa attività/);
    // contratto 0.10.1: niente testo libero, solo le frasi del server
    expect(within(dialog).queryByRole('textbox')).toBeNull();
    await user.click(within(dialog).getByRole('radio', { name: 'La scadenza è vicina.' }));
    await user.click(within(dialog).getByRole('button', { name: 'Invia il sollecito' }));
    const done = await screen.findAllByText(new RegExp(`^Sollecito inviato a ${t.assigneeName} oggi alle \\d\\d:\\d\\d\\. Potrai sollecitare di nuovo domani\\.$`));
    expect(done.length).toBeGreaterThan(0);
  });

  it('il server dice se si può; dopo l’invio i limiti valgono e chi ha l’attività riceve l’avviso', async () => {
    const t = await nudgeableTask();
    // il testo libero non passa più (0.10.1): solo una delle frasi di nudgePhrases
    const free = await api(`/tasks/${t.id}/nudge`, U.franco, { method: 'POST', body: JSON.stringify({ message: 'Serve entro venerdì.' }) });
    expect(free.status).toBe(400);
    const ok = await api(`/tasks/${t.id}/nudge`, U.franco, { method: 'POST', body: JSON.stringify({ messageKey: 'decision_needed' }) });
    expect(ok.status).toBe(201);
    const again = await api(`/tasks/${t.id}/nudge`, U.franco, { method: 'POST', body: '{}' });
    expect(again.status).toBe(409);
    const err = (await again.json()).error;
    expect(err.code).toBe('NUDGE_TOO_SOON');
    const text = nudgeErrorText(new ApiError(409, err.code, err.message, err.details));
    expect(text).toMatch(/^Questa attività è già stata sollecitata nelle ultime 24 ore: potrai sollecitarla di nuovo (oggi|domani|il .+) alle \d\d:\d\d\.$/);
    const d = await (await api(`/tasks/${t.id}`, U.franco)).json();
    expect(d).toMatchObject({ canNudge: false, nudgeCount: 1, lastNudgeByName: 'Franco Serra', lastNudgeMessage: 'Serve una decisione.' });
  });
});

describe('0.10.0 · testi per riga dal server', () => {
  it('«Dopo:» usa la frase del server, il testo del frontend solo come riserva', () => {
    expect(afterText('Dalle cause nascono le azioni correttive.', 'riserva')).toBe('Dopo: dalle cause nascono le azioni correttive.');
    expect(afterText(null, 'si cercano le cause')).toBe('Dopo: si cercano le cause.');
    expect(afterText(null, null)).toBe('');
  });

  it('incidenti, azioni, fornitori e sorveglianza portano whatHappensNext; i fornitori anche myBadges', async () => {
    const inc = await (await api('/incidents', U.franco)).json();
    const incItems = (Array.isArray(inc) ? inc : inc.items) as { status: string; whatHappensNext: string | null }[];
    expect(incItems.some((i) => typeof i.whatHappensNext === 'string' && i.whatHappensNext.endsWith('.'))).toBe(true);
    const ven = await (await api('/vendors', U.franco)).json();
    const venItems = (Array.isArray(ven) ? ven : ven.items) as { badges: string[]; myBadges: string[] }[];
    expect(venItems.length).toBeGreaterThan(0);
    for (const v of venItems) expect(v.myBadges.every((b) => v.badges.includes(b))).toBe(true);
  });

  it('nel dettaglio dell’azione: chi approverebbe il prossimo rinvio, detto prima', async () => {
    const r = await (await api('/actions?filter=all', U.franco)).json();
    const open = ((Array.isArray(r) ? r : r.items) as { id: string; status: string }[]).find((a) => a.status === 'open');
    expect(open).toBeTruthy();
    const d = await (await api(`/actions/${open!.id}`, U.franco)).json();
    expect(d.nextPostponement).toMatchObject({ isReview: expect.any(Boolean) });
    expect(d.nextPostponement.text).toMatch(/rinvio/);
  });
});

describe('0.10.0 · nome breve dell’impiego (voce 14)', () => {
  it('stessa regola del server; i nomi poveri si riconoscono', () => {
    expect(shortNameOf('Chatbot clienti')).toBe('Chatbot clienti');
    const long = 'Banca Alfa · Servizio clienti · Assistente che risponde alle domande dei clienti sui mutui';
    expect(shortNameOf(long).length).toBeLessThanOrEqual(41);
    expect(shortNameOf(long).endsWith('…')).toBe(true);
    expect(shortNameLooksPoor('Sistema 003')).toBe(true);
    expect(shortNameLooksPoor('estrae dall’audio il testo')).toBe(true);
    expect(shortNameLooksPoor('Chatbot clienti')).toBe(false);
  });

  it('chi può modificare l’impiego lo rinomina con «Dai un nome più chiaro»; il registro mostra il nome breve', async () => {
    const id = [...db.systems.keys()].find((k) => /^Sistema 0\d\d/.test(String(db.systems.get(k)!.listItem.name)))!;
    const { user } = renderApp(`/sistemi/${id}`, U.franco);
    await user.click(await screen.findByRole('button', { name: 'Dai un nome più chiaro' }));
    const dialog = await screen.findByRole('dialog');
    const input = within(dialog).getAllByRole('textbox')[0];
    await user.clear(input);
    await user.type(input, 'Lettura fatture fornitori');
    const boxes = within(dialog).getAllByRole('textbox');
    await user.type(boxes[boxes.length - 1], 'Il nome «Sistema» non diceva che cosa fa.');
    await user.click(within(dialog).getAllByRole('button').find((b) => /salva|conferma/i.test(b.textContent ?? ''))!);
    expect(await screen.findByText(/Nome breve salvato: «Lettura fatture fornitori»/)).toBeInTheDocument();
    expect(db.systems.get(id)!.listItem.shortName).toBe('Lettura fatture fornitori');
  });
});

/* ---------------- Utenti e accessi (auth-0.1.9) ---------------- */

async function signInFranco(user: UserEvent) {
  mockAuth.demoMode = false;
  mockAuthState.account(U.franco)!.mfaEnabled = true;
  const field = await screen.findByLabelText('E-mail di lavoro');
  await user.type(field, 'franco.serra@alfa.example');
  await user.type(screen.getByLabelText('Password'), MOCK_PASSWORD);
  await user.click(screen.getByRole('button', { name: 'Accedi' }));
  await user.type(await screen.findByLabelText('Codice a 6 cifre'), MOCK_TOTP);
  await screen.findByText('Franco Serra', { selector: '.user-card__name' });
}

describe('auth-0.1.9 · invitare una persona nuova', () => {
  it('nome, e-mail e ruolo con la riga di spiegazione; dopo: collegamento, durata, una volta sola', async () => {
    mockAuthState.setStrict(true); // auth-0.1.20: con la doppia conferma accesa un ruolo di governo è una proposta
    const { user } = renderApp('/utenti');
    await signInFranco(user);
    await user.click(await screen.findByRole('button', { name: 'Invita una persona nuova' }));
    const dialog = await screen.findByRole('dialog', { name: 'Invita una persona nuova' });
    await user.type(within(dialog).getByLabelText('Nome e cognome'), 'Irene Galli');
    await user.type(within(dialog).getByLabelText('E-mail di lavoro'), 'irene.galli@alfa.example');
    await user.selectOptions(within(dialog).getByLabelText('Ruolo'), 'compliance');
    expect(dialog).toHaveTextContent(/Compliance: controlla che ogni impiego rispetti leggi.*serve il secondo fattore/);
    // ruolo di governo: è una proposta (auth-0.1.10); un ruolo ordinario dà subito il collegamento
    expect(within(dialog).getByRole('button', { name: 'Proponi' })).toBeInTheDocument();
    await user.selectOptions(within(dialog).getByLabelText('Ruolo'), 'hr');
    expect(dialog).toHaveTextContent(/il secondo fattore non è obbligatorio/);
    await user.click(within(dialog).getByRole('button', { name: 'Crea l’invito' }));
    const done = await screen.findByRole('dialog', { name: 'Invito per Irene Galli' });
    expect((within(done).getByLabelText('Collegamento d’invito') as HTMLInputElement).value).toMatch(/\/password\/imposta\/inv-/);
    expect(done).toHaveTextContent(/Vale fino al.*si usa una volta sola/);
    expect(done).toHaveTextContent(/il secondo fattore non è obbligatorio/);
    expect(USERS.some((u) => u.name === 'Irene Galli' && u.role === 'hr')).toBe(true);
  });

  it('indirizzo già usato: «non si può usare», senza dire perché', async () => {
    const { user } = renderApp('/utenti');
    await signInFranco(user);
    await user.click(await screen.findByRole('button', { name: 'Invita una persona nuova' }));
    const dialog = await screen.findByRole('dialog', { name: 'Invita una persona nuova' });
    await user.type(within(dialog).getByLabelText('Nome e cognome'), 'Laura Bis');
    await user.type(within(dialog).getByLabelText('E-mail di lavoro'), 'laura.conti@alfa.example');
    await user.selectOptions(within(dialog).getByLabelText('Ruolo'), 'hr');
    await user.click(within(dialog).getByRole('button', { name: 'Crea l’invito' }));
    const alert = await within(dialog).findByRole('alert');
    expect(alert).toHaveTextContent(/^Questo indirizzo non si può usare/);
    expect(alert).not.toHaveTextContent(/esiste|già registrat|altra organizzazione/);
  });
});

describe('auth-0.1.9 · cambiare il ruolo', () => {
  it('le conseguenze prima di confermare, in parole', () => {
    const toAud = roleChangeConsequences('Marco', 'system_owner', 'auditor').join(' ');
    expect(toAud).toMatch(/passano a un’altra persona ammessa.*decadono/);
    expect(toAud).toMatch(/non può essere responsabile di impieghi/);
    expect(toAud).toMatch(/sessioni aperte si chiudono subito/);
    const fromAud = roleChangeConsequences('Elena', 'auditor', 'compliance').join(' ');
    expect(fromAud).toMatch(/Esce dalle squadre.*passano a un altro auditor.*sospese/);
    expect(fromAud).toMatch(/secondo fattore/);
    for (const [code, re] of [['CANNOT_CHANGE_OWN_ROLE', /Non puoi cambiare il tuo ruolo/], ['LAST_CAIO', /unico CAIO attivo/], ['ROLE_UNCHANGED', /Ha già questo ruolo/]] as const)
      expect(userAdminError(new ApiError(409, code, 'x', {}))).toMatch(re);
  });

  it('diventare auditor: prima deve lasciare gli impieghi (quali e dove); poi un altro ruolo si cambia', async () => {
    mockAuthState.setStrict(true);
    const rinaldi = userById(U.rinaldi)!;
    const { user } = renderApp('/utenti');
    await signInFranco(user);
    await user.click(await screen.findByRole('button', { name: `Cambia il ruolo di ${rinaldi.name}` }));
    const dialog = await screen.findByRole('dialog', { name: `Cambia il ruolo di ${rinaldi.name}` });
    await user.selectOptions(within(dialog).getByLabelText('Nuovo ruolo'), 'auditor');
    const warn = await within(dialog).findByText(/Prima deve lasciare/);
    const box = warn.closest('.notice') as HTMLElement;
    expect(within(box).getAllByRole('link').length).toBeGreaterThan(1);
    // chi è bloccato ha l'azione a un clic: «Affida a un'altra persona» apre la scheda con la scelta già aperta
    const affida = within(box).getAllByRole('link', { name: /^Affida .+ a un’altra persona$/ });
    expect(affida.length).toBeGreaterThan(0);
    for (const a of affida) expect(a.getAttribute('href')).toMatch(/^\/sistemi\/[^?]+\?affida=1$/);
    expect(within(dialog).getByRole('button', { name: 'Proponi: Auditor' })).toBeDisabled();
    // un ruolo diverso: si conferma e la persona è disconnessa
    await user.selectOptions(within(dialog).getByLabelText('Nuovo ruolo'), 'security');
    await user.type(within(dialog).getByLabelText(/Perché cambia/), 'Passa alla sicurezza informatica da gennaio.');
    await user.click(within(dialog).getByRole('button', { name: 'Cambia in Security' }));
    expect(await screen.findByText(/ora è Security: le sue sessioni aperte sono state chiuse/)).toBeInTheDocument();
    expect(rinaldi.role).toBe('security');
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('testi delle persone: identici, mai ripuliti', () => {
  it('«evidenza», «board» e un codice INC-… scritti da una persona restano come sono', async () => {
    const { retireWords, outsideQuotes } = await import('../lib/glossary');
    const { plainServerText } = await import('../api/client');
    const { plainServerText: wizardPlain } = await import('./wizard/wizardText');
    const mine = 'Evidenza per il board su INC-2026-001';
    // incastonato tra virgolette in una frase del server: la frase si ripulisce, la citazione no
    expect(retireWords(`Revisionare l’evidenza «${mine}» per il board`)).toBe(`Revisionare la prova «${mine}» per il vertice`);
    expect(retireWords(`Caricare "${mine}"`)).toBe(`Caricare "${mine}"`);
    expect(plainServerText(`Non puoi decidere tu (SoD-RED-1): hai scritto «${mine}».`)).toBe(`Non puoi decidere tu: hai scritto «${mine}».`);
    expect(wizardPlain(`Ti avviso io su «Ti avviso io: ${mine}»`)).toBe(`Ti avvisiamo noi su «Ti avviso io: ${mine}»`);
    expect(outsideQuotes('a «b» c', (p) => p.toUpperCase())).toBe('A «b» C');
  });

  it('la Storia mostra la frase del server (presentation) e, nei dettagli, il testo registrato identico (summary)', async () => {
    const sys = db.systems.get([...db.systems.keys()][0])!;
    const stored = 'Caricata l’evidenza per il board (INC-2026-001)';
    // la frase la compone il server: il frontend la mostra com'è, senza ripulirla (qui contiene apposta «evidenza» tra virgolette)
    const shown = 'Caricata la prova «Evidenza per il board»';
    sys.audit.unshift({ ...sys.audit[0], id: 'a-m10', summary: stored, presentation: shown, action: 'evidence.uploaded' } as typeof sys.audit[0]);
    const { user } = renderApp(`/sistemi/${sys.listItem.id}`, U.franco);
    await user.click(await screen.findByRole('tab', { name: 'Storia' }));
    expect(await screen.findByText(shown)).toBeInTheDocument();
    expect(screen.queryByText(stored)).toBeNull();
    await user.click(screen.getByRole('checkbox', { name: /Mostra i dettagli tecnici/ }));
    expect(screen.getByText(`Registrato come: ${stored}`)).toBeInTheDocument();
  });

  it('senza presentation (voci di prima) si mostra il testo salvato, identico; i titoli delle attività non si ripuliscono', async () => {
    const { normalizeTaskListItem } = await import('../api/normalize');
    const t = normalizeTaskListItem({ id: 't', title: 'Evidenza per il board su INC-2026-001', context: 'Incidente · Evidenza per il board' });
    expect(t.title).toBe('Evidenza per il board su INC-2026-001');
    expect(t.context).toBe('Incidente · Evidenza per il board');
    const { historyText } = await import('../lib/auditText');
    expect(historyText({ summary: 'VER-2026-002 · Indipendenza dichiarata', presentation: null })).toBe('VER-2026-002 · Indipendenza dichiarata');
    expect(historyText({ summary: 'VER-2026-002 · Indipendenza dichiarata', presentation: 'Indipendenza dichiarata' })).toBe('Indipendenza dichiarata');
  });
});

describe('auth-0.1.10 · proposta in attesa della seconda persona', () => {
  it('un esito «in attesa di conferma» non dice che il cambio è già avvenuto', async () => {
    const { proposalText } = await import('./auth/UserDialogs');
    const { normalizeProposal } = await import('../api/auth');
    const p = normalizeProposal({ id: 'p1', kind: 'role', status: 'pending', summary: 'Marco Rinaldi passa da Responsabile a CAIO', confirmers: [{ id: 'a', name: 'Laura Conti' }, { id: 'b', name: 'Roberto Galli' }] });
    expect(proposalText(p)).toBe('Proposta registrata: Marco Rinaldi passa da Responsabile a CAIO. Vale solo quando la conferma Laura Conti o Roberto Galli; fino ad allora non cambia niente. Ti avvisiamo quando decide.');
  });
});

describe('M11 · affidare un impiego a un’altra persona', () => {
  it('su un impiego in esercizio è una proposta: il responsabile resta, conferma Compliance, poi cambia', async () => {
    const s = db.systems.get(SYS_001)!;
    const before = s.listItem.ownerId;
    const giulia = userById(U.giulia)!;
    const { user } = renderApp(`/sistemi/${SYS_001}`, U.franco);
    await user.click(await screen.findByRole('button', { name: 'Affida a un’altra persona' }));
    const dialog = await screen.findByRole('dialog', { name: /^Affida «.+» a un’altra persona$/ });
    expect(dialog).toHaveTextContent(/lo conferma Compliance o il CAIO, una persona diversa da te/);
    const select = within(dialog).getByLabelText('Nuovo responsabile') as HTMLSelectElement;
    await waitFor(() => expect(select.options.length).toBeGreaterThan(2));
    // 0.10.2: l'elenco viene da GET /people?purpose=system_owner: l'auditor c'è ma non si sceglie, con il motivo del server
    const elena = [...select.options].find((o) => o.value === U.elena)!;
    expect(elena.disabled).toBe(true);
    expect(elena.textContent).toMatch(/non può: un auditor non può essere responsabile di impieghi/);
    // senza scelta non parte
    await user.type(within(dialog).getByLabelText('Motivazione (obbligatoria)'), 'Giulia segue ora questo processo.');
    await user.click(within(dialog).getByRole('button', { name: 'Proponi il cambio' }));
    expect(await within(dialog).findByText('Scegli la persona a cui affidare l’impiego.')).toBeInTheDocument();
    await user.selectOptions(select, U.giulia);
    await user.click(within(dialog).getByRole('button', { name: 'Proponi il cambio' }));
    expect(await screen.findByText(new RegExp(`Proposta registrata: «.+» passa a ${giulia.name} quando la conferma .+\. Ti avvisiamo quando decide\.`))).toBeInTheDocument();
    expect(s.listItem.ownerId).toBe(before);
    const pd = s.card.pendingDeclaration;
    expect(pd.changes.map((c: { field: string }) => c.field)).toEqual(['ownerId']);
    expect(pd.reasons[0]).toBe(`affida l’impiego a ${giulia.name}`);
    // chi ha chiesto non conferma; Compliance sì
    expect((await api(`/tasks/${pd.taskId}/decision`, U.franco, { method: 'POST', body: JSON.stringify({ action: 'approve', rationale: 'Confermo io stesso il cambio.' }) })).status).toBe(403);
    expect((await api(`/tasks/${pd.taskId}/decision`, U.laura, { method: 'POST', body: JSON.stringify({ action: 'approve', rationale: 'Giulia segue davvero il processo.' }) })).status).toBe(200);
    expect(s.listItem.ownerId).toBe(U.giulia);
    expect(s.listItem.ownerName).toBe(giulia.name);
  });

  it('il server rifiuta auditor e vertice con un motivo in parole; ?affida=1 apre la scelta da solo', async () => {
    const r = await api(`/systems/${SYS_001}`, U.franco, { method: 'PATCH', body: JSON.stringify({ ownerId: U.elena, rationale: 'Proviamo con l’auditor.' }) });
    expect(r.status).toBe(400);
    const body = await r.json();
    expect(JSON.stringify(body)).toMatch(/non può essere responsabile di un impiego/);
    renderApp(`/sistemi/${SYS_001}?affida=1`, U.franco);
    expect(await screen.findByRole('dialog', { name: /^Affida «.+» a un’altra persona$/ })).toBeInTheDocument();
  });
});

describe('M11 · intestazioni per scheda e campi nuovi collegati', () => {
  it('«In attesa di altri»: l’intestazione parla di ciò che aspetta altri e del sollecito, non delle cose da fare', async () => {
    renderApp('/attivita?filtro=waiting', U.franco);
    const status = await screen.findByText(/(Una cosa che ti riguarda aspetta|\d+ cose che ti riguardano aspettano) un’altra persona/, {}, { timeout: 5000 });
    expect(status).toHaveTextContent(/puoi sollecitare/);
    expect(screen.queryByText(/^Hai \d+ cose? da fare/)).toBeNull();
    expect(screen.getByText(/Tu non devi fare niente qui/)).toBeInTheDocument();
    // i gruppi parlano della scheda aperta: non «Richiedono una tua decisione»
    expect(screen.queryByRole('heading', { name: 'Richiedono una tua decisione' })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Da fare o da verificare' })).toBeNull();
  });

  it('esami del Wizard: «ultimo esito» in parole dal server, accanto al titolo', async () => {
    renderApp('/wizard', U.marta);
    expect(await screen.findByText(/ultimo esito: da esaminare/)).toBeInTheDocument();
  });

  it('contestazione aperta di un fornitore: la descrizione arriva identica', async () => {
    const d = venDb.disputes.get(DSP.november)!;
    const r = await (await api(`/vendors/${VEN.altavela}`, U.franco)).json();
    const open = (r.vendor ?? r).openDisputes as { id: string; description: string }[];
    const mine = open.find((x) => x.id === d.id)!;
    expect(mine.description).toBeTruthy();
    renderApp(`/fornitori/${VEN.altavela}`, U.franco);
    expect(await screen.findByRole('link', { name: `Contestazione: ${mine.description}` })).toBeInTheDocument();
  });

  it('i riferimenti di legge della proposta stanno solo dentro «Perché conta»', async () => {
    const luca = [...wizardDb.sessions.values()].find((s) => s.authorId === U.luca)!;
    renderApp(`/wizard/${luca.id}`, U.luca);
    const why = await screen.findByText('Perché, con le tue risposte');
    const block = why.closest('.wz-block') as HTMLElement;
    const details = within(block).getByText('Perché conta').closest('details') as HTMLElement;
    expect(details).toHaveTextContent(/Riferimento: AI Act, art\./);
    const law = details.querySelector('.why__law')!.textContent!.replace(/^Riferimento:\s*/, '');
    // identici e solo lì: fuori da «Perché conta» non compaiono
    const outside = document.body.textContent!.split(details.textContent!).join('');
    expect(outside).not.toContain(law);
  });
});
