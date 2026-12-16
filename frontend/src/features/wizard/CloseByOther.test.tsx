import { describe, expect, it } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import { U } from '../../mocks/data';
import { wizardDb } from '../../mocks/wizard';
import { renderApp } from '../../test/render';
import { notificationHref, splitTimes, type AppNotification } from '../../api/notifications';

/** La sessione interrotta di Sara Vitale (Alfa, in corso, non inviata). */
const saraSession = () => [...wizardDb.sessions.values()].find((s) => s.authorId === U.sara && s.status === 'in_corso')!;

describe('0.9.7 · chiudere la sessione del Wizard di un’altra persona', () => {
  it('Compliance la chiude solo con il motivo; l’autore vede chi l’ha chiusa e perché', async () => {
    const s = saraSession();
    const first = renderApp(`/wizard/${s.id}`, U.laura);
    const { user } = first;
    // prima: sessione non inviata, in sola lettura, nessun «inviata»
    expect(await screen.findByRole('heading', { name: 'Non ancora inviata' })).toBeInTheDocument();
    expect(screen.queryByText('Proposta inviata')).not.toBeInTheDocument();
    await user.click(await screen.findByRole('button', { name: 'Chiudi la sessione al posto dell’autore' }));
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveTextContent(/riceve subito un avviso con il tuo nome e il motivo/);
    await user.type(within(dialog).getByRole('textbox'), 'Il progetto è stato fermato dalla direzione.');
    await user.click(within(dialog).getByRole('button', { name: 'Chiudi e registra' }));
    await waitFor(() => expect(wizardDb.sessions.get(s.id)!.status).toBe('abbandonata'));
    expect(await screen.findByText('Sessione chiusa')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Apri l’esame' })).not.toBeInTheDocument();
    // chi chiude legge che l'ha chiusa lui e che l'autore riceve l'avviso; il titolo non gli parla come se fosse l'autore
    expect(screen.getByText(/L’hai chiusa tu, senza inviarla.*Sara Vitale riceve un avviso/)).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('La sessione di Sara Vitale è chiusa senza invio.');
    expect(screen.getByText('Il racconto di Sara Vitale')).toBeInTheDocument();
    first.unmount();

    renderApp(`/wizard/${s.id}`, U.sara);
    expect(await screen.findByText(/Il motivo: «Il progetto è stato fermato dalla direzione\.»/)).toBeInTheDocument();
    expect(screen.getByText('Laura Conti', { selector: 'strong' })).toBeInTheDocument();
  });

  it('chi non può chiuderla non ha il pulsante', async () => {
    const s = saraSession();
    renderApp(`/wizard/${s.id}`, U.paolo);
    // la sessione si apre (o si nega) ma il comando per chiuderla al posto dell'autore non c'è
    await screen.findByRole('heading', { level: 1 });
    expect(screen.queryByRole('button', { name: 'Chiudi la sessione al posto dell’autore' })).not.toBeInTheDocument();
  });

  it('0.10.0: chi e perché stanno nella sessione (`closure`); l’avviso ha il motivo nel testo e porta alla sessione', async () => {
    const s = saraSession();
    const res = await fetch(`/api/v1/wizard/sessions/${s.id}/close`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Demo-User': U.laura }, body: JSON.stringify({ rationale: 'Progetto fermo da mesi, nessuno lo segue.' }) });
    expect(res.status).toBe(200);
    expect(wizardDb.sessions.get(s.id)!.closure).toMatchObject({ byName: 'Laura Conti', byAuthor: false, reason: 'Progetto fermo da mesi, nessuno lo segue.' });
    const r = await (await fetch('/api/v1/notifications?limit=30', { headers: { 'X-Demo-User': U.sara } })).json();
    const n = (r.items as AppNotification[]).find((x) => x.event === 'wizard.session_closed_by_other')!;
    expect(n.title).toBe(`Laura Conti ha chiuso la tua sessione del Wizard${s.title ? ` «${s.title}»` : ''} senza invio`);
    expect(n.body).toMatch(/^Motivo: Progetto fermo da mesi/);
    expect(notificationHref(n)).toBe(`/wizard/${s.id}`);
    expect(splitTimes('Proposta decaduta su INC-2026-001 (3 volte)')).toEqual({ title: 'Proposta decaduta su INC-2026-001', times: 3 });
  });
});
