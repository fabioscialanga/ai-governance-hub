import { describe, expect, it } from 'vitest';
import { screen, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '../mocks/server';
import { db, SYS, U } from '../mocks/data';
import { renderApp } from '../test/render';

const HOSTILE = '<img src=x onerror="window.__pwned=1"><script>window.__pwned=2</script>';

describe('Sicurezza del frontend (SEC-56, SEC-59)', () => {
  it('i testi del server e degli utenti sono resi come testo, mai come markup', async () => {
    const s = db.systems.get(SYS.smarthub)!;
    s.card.name = `SmartHub ${HOSTILE}`;
    s.card.description = HOSTILE;
    s.audit[0].summary = HOSTILE;
    s.audit[0].rationale = HOSTILE;
    renderApp(`/sistemi/${SYS.smarthub}`);
    // 0.10.0: in testa il nome breve (il nome lungo è sotto, «Nome completo»): sempre testo, mai markup
    expect(await screen.findByRole('heading', { level: 1, name: /^SmartHub <img src=x/ })).toBeInTheDocument();
    expect(await screen.findByText((_, el) => el?.tagName === 'P' && (el.textContent ?? '').includes(`Nome completo: «SmartHub ${HOSTILE}»`))).toBeInTheDocument();
    expect((await screen.findAllByText(HOSTILE)).length).toBeGreaterThan(0);
    expect(document.querySelector('img')).toBeNull();
    expect(document.querySelector('main script')).toBeNull();
    expect((window as unknown as { __pwned?: number }).__pwned).toBeUndefined();
  });

  it('i messaggi d’errore del server sono testo', async () => {
    server.use(
      http.get('*/api/v1/dashboard', () =>
        HttpResponse.json({ error: { code: 'STATE_NOT_ALLOWED', message: HOSTILE, details: {} } }, { status: 422 }),
      ),
    );
    renderApp('/');
    expect(await screen.findByText(HOSTILE)).toBeInTheDocument();
    expect(document.querySelector('img')).toBeNull();
  });

  it('le proposte del Navigator sono riconoscibili e non si applicano con un clic', async () => {
    const { user } = renderApp('/');
    const proposal = await screen.findByRole('region', { name: /Proposta dell’assistente/ });
    expect(proposal).toHaveTextContent('Proposta dell’assistente · bozza');
    expect(proposal).toHaveTextContent('non cambia nulla finché una persona non lo accetta');
    // "Accetta" non è disponibile finché non si aprono le fonti, e poi chiede una motivazione
    expect(within(proposal).queryByRole('button', { name: 'Accetta la proposta' })).not.toBeInTheDocument();
    await user.click(within(proposal).getByRole('button', { name: 'Verifica le fonti' }));
    await user.click(within(proposal).getByRole('button', { name: 'Accetta la proposta' }));
    const dialog = screen.getByRole('dialog', { name: 'Accetta la proposta dell’assistente' });
    await user.click(within(dialog).getByRole('button', { name: 'Accetta e registra' }));
    expect(within(dialog).getByRole('alert')).toHaveTextContent('La motivazione è obbligatoria.');
    const tenant = Object.values(db.tenants).find((t) => t.proposals.length)!;
    expect(tenant.proposals.every((p: { status: string }) => p.status === 'draft')).toBe(true);
  });

  it('in localStorage resta solo l’utente demo scelto; niente dati sensibili negli URL delle API', async () => {
    const urls: string[] = [];
    server.events.on('request:start', ({ request }) => urls.push(request.url));
    renderApp(`/sistemi/${SYS.smarthub}`, U.franco);
    await screen.findByRole('heading', { level: 1 });
    expect(Object.keys(window.localStorage)).toEqual(['agh.demoUser']);
    expect(urls.some((u) => /rationale|motivazione|X-Demo-User/i.test(u))).toBe(false);
    server.events.removeAllListeners();
  });
});
