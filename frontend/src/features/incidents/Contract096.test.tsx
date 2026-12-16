import { afterEach, describe, expect, it } from 'vitest';
import { screen } from '@testing-library/react';
import { renderApp } from '../../test/render';
import { db, inactiveUsers, U } from '../../mocks/data';
import { INC, incDb } from '../../mocks/incidents';
import { DSP, venDb } from '../../mocks/vendors';

/* Contratto 0.9.6 (T-204/T-205): una riduzione in sospeso non blocca mai chi protegge; senza nessuno che decida decade. */

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

async function api(user: string, path: string, method = 'GET', body?: unknown) {
  const r = await fetch(`http://localhost/api/v1${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', 'X-Demo-User': user },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: r.status, body: (await r.json().catch(() => null)) as Json };
}

/** Una comunicazione ancora da fare su un incidente vivo di Alfa (Supporto Clienti, responsabile Laura): la si prepara. */
function liveObligation() {
  const inc = incDb.incidents.get(INC.supporto)!;
  inc.status = 'analysis';
  const o = inc.obligations[0];
  Object.assign(o, { status: 'due', assessment: 'required', pending: null, ownerId: U.paolo, deadlineAt: new Date(Date.now() + 48 * 3_600_000).toISOString(), clockStartAt: new Date(Date.now() - 3_600_000).toISOString() });
  // la proposta la fa Compliance di un altro impiego? Qui Laura è parte (responsabile): propone, ma non decide
  return { inc, o };
}

afterEach(() => inactiveUsers.clear());

describe('0.9.6 · comunicazione con esclusione in attesa', () => {
  it('restano possibili invio e ritorno a «dovuta»; un secondo «non dovuta» è 409; l’invio chiude la proposta', async () => {
    const { inc, o } = liveObligation();
    const proposer = U.laura;
    const p = await api(proposer, `/notification-obligations/${o.id}`, 'PATCH', { assessment: 'not_required', rationale: 'Nessun dato personale coinvolto.' });
    expect(p.status).toBe(202);
    expect(p.body.lapsed).toBeUndefined();
    const list = await api(U.franco, `/incidents/${inc.id}/obligations`);
    const view = list.body.items.find((x: Json) => x.id === o.id);
    expect(view.pendingExclusion).not.toBeNull();
    expect(view.allowedActions).toEqual(['assess', 'submit']);
    const again = await api(U.franco, `/notification-obligations/${o.id}`, 'PATCH', { assessment: 'not_required', rationale: 'Ancora non dovuta, secondo me.' });
    expect(again.status).toBe(409);
    const sent = await api(U.franco, `/notification-obligations/${o.id}/submit`, 'POST', {
      submittedAt: new Date().toISOString(), recipient: 'Autorità', channel: 'PEC', factsEstablished: 'Fatti accertati fin qui.',
    });
    expect(sent.status).toBe(200);
    expect(sent.body.obligation.pendingExclusion).toBeNull();
    expect(db.tasks.get(p.body.approvalTaskId)!.detail.outcome).toBe('superseded');
  });

  it('senza nessuno che possa decidere la proposta decade subito (202, lapsed) e la pagina lo dice, mai «in attesa»', async () => {
    const { inc, o } = liveObligation();
    inactiveUsers.add(U.franco); // l'unico CAIO: senza di lui nessuno può decidere (Laura propone ed è responsabile)
    const r = await api(U.laura, `/notification-obligations/${o.id}`, 'PATCH', { assessment: 'not_required', rationale: 'Nessun dato personale coinvolto.' });
    expect(r.status).toBe(202);
    expect(r.body.lapsed).toBe(true);
    expect(r.body.lapseOutcome).toMatch(/manca chi può decidere/);
    expect(r.body.obligation.pendingExclusion).toBeNull();
    expect(db.tasks.get(r.body.approvalTaskId)!.detail.outcome).toBe('lapsed_no_decider');
    expect(inc.events.some((e) => e.action === 'decision.lapsed_no_decider')).toBe(true);
  });

  it('la pagina dell’incidente dice che cosa vale nel frattempo e offre l’invio', async () => {
    const { inc, o } = liveObligation();
    await api(U.laura, `/notification-obligations/${o.id}`, 'PATCH', { assessment: 'not_required', rationale: 'Nessun dato personale coinvolto.' });
    const { user } = renderApp(`/incidenti/${inc.id}`, U.franco);
    const summary = await screen.findByText('Comunicazioni dovute', { selector: 'summary, summary *' }).catch(() => null);
    if (summary) {
      const det = summary.closest('details');
      if (det && !det.open) await user.click(summary);
    }
    expect(await screen.findByText(/Finché nessuno decide, la comunicazione resta dovuta: puoi inviarla\./)).toBeInTheDocument();
    expect(screen.getAllByText(/Nel frattempo vale:/).length).toBeGreaterThan(0);
    expect(screen.getAllByRole('button', { name: 'Registra l’invio' }).length).toBeGreaterThan(0);
    expect(screen.getAllByRole('button', { name: /Riporta a «dovuta»/ }).length).toBeGreaterThan(0);
  });
});

describe('0.9.6 · azione in riesame e penale con rinuncia in attesa', () => {
  it('in riesame il responsabile allega la prova e dichiara eseguita: il riesame si chiude da solo', async () => {
    const a = [...incDb.actions.values()].find((x) => x.status === 'open' && x.ownerId && x.verifierId && x.verifierId !== x.ownerId && x.originType !== 'audit_finding')!;
    a.status = 'under_review';
    const view = await api(a.ownerId!, `/actions/${a.id}`);
    expect(view.body.allowedActions).toEqual(expect.arrayContaining(['attach_proof', 'declare_done']));
    a.proofs.push({ documentId: 'p-096', filename: 'prova.pdf', sha256: 'x'.repeat(64), mimeType: 'application/pdf', sizeBytes: 10, uploadedBy: a.ownerId!, uploadedAt: new Date().toISOString(), note: null });
    const done = await api(a.ownerId!, `/actions/${a.id}/declare-done`, 'POST', { rationale: 'Fatto e documentato con la prova.' });
    expect([200, 201]).toContain(done.status);
    expect(a.status).toBe('declared_done');
  });

  it('con la rinuncia in attesa si può applicare la penale (supera la rinuncia); non si può rinunciare di nuovo', async () => {
    const d = venDb.disputes.get(DSP.november)!;
    Object.assign(d, { sentAt: d.sentAt ?? new Date().toISOString(), penaltyWaiverStatus: 'pending', penaltyDecision: null, penaltyWaiverTaskId: null });
    const v = await api(U.chiara, `/vendor-disputes/${d.id}`);
    expect(v.body.permissions.canDecidePenalty).toBe(true);
    expect(v.body.permissions.penaltyOptions).toEqual(['applied']);
    const w = await api(U.chiara, `/vendor-disputes/${d.id}/penalty`, 'POST', { decision: 'waived', rationale: 'Proviamo ancora a rinunciare.' });
    expect(w.status).toBe(409);
    expect(w.body.error.code).toBe('PENALTY_WAIVER_PENDING');
    const ok = await api(U.chiara, `/vendor-disputes/${d.id}/penalty`, 'POST', { decision: 'applied', rationale: 'Il fornitore non ha rimediato in tempo.' });
    expect(ok.status).toBe(200);
    expect(d.penaltyWaiverStatus).toBe('superseded');
  });
});
