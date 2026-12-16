/**
 * Proposte del Navigator: non cambiano dati di governance finché una persona non le accetta;
 * riportano le fonti; la risoluzione richiede motivazione e ruolo adeguato.
 * Requisiti: contratto §Proposte e regola 3; SEC-14, SEC-53, SEC-55.
 */
import { describe, expect, test } from 'vitest';
import { config, TEST_PREFIX } from '../src/config.js';
import { api, asList, describe as d, idOf, randomUuid } from '../src/http.js';
import { auditEvents, governanceSnapshot, newEvents, stableJson, tenantAData, tenants, userWithRole } from '../src/fixtures.js';

interface ProposalRef {
  id: string;
  status: string;
  systemId?: string;
  raw: any;
}

let proposalsPromise: Promise<ProposalRef[]> | undefined;
/** Proposte del tenant A, associate al sistema tramite GET /proposals?systemId= (il record non lo contiene). */
function proposalsA(): Promise<ProposalRef[]> {
  return (proposalsPromise ??= (async () => {
    const t = await tenants();
    const a = await tenantAData();
    const refs: ProposalRef[] = a.proposals.map((p) => ({ id: idOf(p)!, status: p.status, systemId: p.systemId, raw: p }));
    for (const systemId of a.systemIds.slice(0, 10)) {
      const res = await api('GET', '/proposals', { user: t.A.user, query: { systemId } });
      for (const p of asList(res.body)) {
        const ref = refs.find((r) => r.id === idOf(p));
        if (ref && !ref.systemId) ref.systemId = systemId;
      }
    }
    return refs;
  })());
}

async function dashboardGovernance(user: string): Promise<string> {
  const res = await api('GET', '/dashboard', { user });
  return stableJson({ governance: res.body?.governance, portfolio: res.body?.portfolio });
}

/** Proposta ancora in bozza (stato riletto ogni volta: altri test possono averla risolta). */
async function draftWithSystem() {
  const list = await proposalsA();
  const t = await tenants();
  const fresh = new Map(asList((await api('GET', '/proposals', { user: t.A.user })).body).map((p) => [idOf(p), p.status]));
  const drafts = list.filter((p) => fresh.get(p.id) === 'draft');
  return drafts.find((p) => p.systemId) ?? drafts[0];
}

/**
 * Fotografia dei dati di governance toccati dalla proposta: scheda, catena di conformità e
 * workflow del sistema collegato. Lo score del tenant (dashboard) è escluso perché altri processi
 * sullo stesso database di sviluppo lo fanno variare; con un DB dedicato si può includere con
 * AGH_SNAPSHOT_DASHBOARD=1.
 */
async function fullSnapshot(user: string, systemId?: string) {
  const dash = process.env.AGH_SNAPSHOT_DASHBOARD === '1' ? await dashboardGovernance(user) : null;
  return JSON.stringify([dash, systemId ? await governanceSnapshot(user, systemId) : null]);
}

describe('[contratto] forma delle proposte', () => {
  test('GET /proposals → elenco con id, title, body, sources[], status ammesso', async ({ skip }) => {
    const t = await tenants();
    const res = await api('GET', '/proposals', { user: t.A.user });
    expect(res.status, d(res)).toBe(200);
    const list = asList(res.body);
    if (list.length === 0) skip('nessuna proposta nel seed del tenant A');
    for (const p of list) {
      for (const k of ['id', 'title', 'body', 'sources', 'status']) expect(p, `campo ${k}`).toHaveProperty(k);
      expect(['draft', 'accepted', 'dismissed']).toContain(p.status);
      expect(Array.isArray(p.sources)).toBe(true);
    }
  });

  test('[SEC-53] ogni proposta riporta almeno una fonte', async ({ skip }) => {
    const list = await proposalsA();
    if (list.length === 0) skip('nessuna proposta nel seed del tenant A');
    for (const p of list) expect(p.raw.sources?.length ?? 0, `proposta ${p.id} senza fonti`).toBeGreaterThan(0);
  });
});

describe('[contratto] una proposta non modifica dati di governance finché non è accettata', () => {
  test('consultare le proposte non cambia sistema, catena di conformità, workflow e score', async ({ skip }) => {
    const t = await tenants();
    const p = await draftWithSystem();
    if (!p) skip('nessuna proposta in stato draft nel tenant A');
    const before = await fullSnapshot(t.A.user, p!.systemId);
    await api('GET', '/proposals', { user: t.A.user });
    if (p!.systemId) await api('GET', '/proposals', { user: t.A.user, query: { systemId: p!.systemId } });
    expect(await fullSnapshot(t.A.user, p!.systemId)).toBe(before);
  });

  const invalidBodies: [string, unknown][] = [
    ['senza rationale', { outcome: 'accepted' }],
    ['rationale vuota', { outcome: 'accepted', rationale: '   ' }],
    ['outcome non previsto', { outcome: 'applied', rationale: 'Applicazione automatica della proposta' }],
    ['senza outcome', { rationale: 'Motivazione senza esito' }],
  ];
  for (const [label, body] of invalidBodies) {
    test(`risoluzione ${label} → 400, proposta ancora draft e dati invariati`, async ({ skip }) => {
      const t = await tenants();
      const p = await draftWithSystem();
      if (!p) skip('nessuna proposta in stato draft nel tenant A');
      const before = await fullSnapshot(t.A.user, p!.systemId);
      const res = await api('POST', `/proposals/${p!.id}/resolve`, { user: t.A.user, json: body });
      expect(res.status, d(res)).toBe(400);
      expect(await fullSnapshot(t.A.user, p!.systemId)).toBe(before);
      const again = asList((await api('GET', '/proposals', { user: t.A.user })).body).find((x) => idOf(x) === p!.id);
      expect(again?.status).toBe('draft');
    });
  }

  test('[SEC-14] il board non può accettare una proposta → 403, dati invariati', async ({ skip }) => {
    const t = await tenants();
    const board = await userWithRole('A', 'board');
    const p = await draftWithSystem();
    if (!board || !p) skip('utente board o proposta draft non disponibili');
    const before = await fullSnapshot(t.A.user, p!.systemId);
    const res = await api('POST', `/proposals/${p!.id}/resolve`, {
      user: board,
      json: { outcome: 'accepted', rationale: 'Accettazione da parte di un ruolo non autorizzato' },
    });
    expect(res.status, d(res)).toBe(403);
    expect(await fullSnapshot(t.A.user, p!.systemId)).toBe(before);
  });

  test('non esistono scorciatoie per applicare una proposta senza risolverla', async ({ skip }) => {
    const t = await tenants();
    const p = await draftWithSystem();
    if (!p) skip('nessuna proposta in stato draft nel tenant A');
    for (const path of [`/proposals/${p!.id}/apply`, `/proposals/${p!.id}/accept`, `/proposals/${p!.id}`]) {
      for (const method of ['POST', 'PATCH', 'PUT']) {
        const res = await api(method, path, { user: t.A.user, json: { status: 'accepted', rationale: 'scorciatoia' } });
        expect([404, 405], d(res)).toContain(res.status);
      }
    }
  });

  test('archiviare una proposta (dismissed) non modifica i dati e produce un evento (AGH_ALLOW_DESTRUCTIVE=1)', async ({ skip }) => {
    if (!config.allowDestructive) skip('consuma una proposta del seed: abilitare con AGH_ALLOW_DESTRUCTIVE=1');
    const t = await tenants();
    const p = await draftWithSystem();
    if (!p) skip('nessuna proposta in stato draft nel tenant A');
    const before = await fullSnapshot(t.A.user, p!.systemId);
    const eventsBefore = p!.systemId ? (await auditEvents(t.A.user, p!.systemId)).events : [];
    const rationale = `${TEST_PREFIX} proposta non pertinente ${randomUuid()}`;
    const res = await api('POST', `/proposals/${p!.id}/resolve`, { user: t.A.user, json: { outcome: 'dismissed', rationale } });
    expect(res.status, d(res)).toBeLessThan(300);
    expect(await fullSnapshot(t.A.user, p!.systemId)).toBe(before);
    if (p!.systemId) {
      const added = newEvents(eventsBefore, (await auditEvents(t.A.user, p!.systemId)).events);
      expect(JSON.stringify(added), 'archiviazione non registrata').toContain(rationale);
    }
    const again = await api('POST', `/proposals/${p!.id}/resolve`, { user: t.A.user, json: { outcome: 'accepted', rationale } });
    expect([400, 409], `una proposta già risolta non deve poter essere risolta di nuovo: ${d(again)}`).toContain(again.status);
  });

  test('proposta già risolta → nuova risoluzione rifiutata (409)', async ({ skip }) => {
    const t = await tenants();
    const fresh = asList((await api('GET', '/proposals', { user: t.A.user })).body);
    let resolved = fresh.find((p) => p.status !== 'draft');
    // fase 13: il test non dipende più dall'ordine casuale. Se nessun altro test ha già risolto una proposta,
    // ne archivia una lui (ambiente dedicato).
    if (!resolved && config.allowDestructive) {
      const draft = await draftWithSystem();
      if (draft) {
        const first = await api('POST', `/proposals/${draft.id}/resolve`, { user: t.A.user, json: { outcome: 'dismissed', rationale: `${TEST_PREFIX} archiviata per provare la doppia risoluzione` } });
        expect(first.status, d(first)).toBeLessThan(300);
        resolved = { ...draft.raw, id: draft.id, status: 'dismissed' };
      }
    }
    if (!resolved) skip('nessuna proposta già risolta né in bozza nel tenant A (eseguire sec-env.ps1 reset, o AGH_ALLOW_DESTRUCTIVE=1)');
    const res = await api('POST', `/proposals/${idOf(resolved)}/resolve`, {
      user: t.A.user,
      json: { outcome: resolved.status === 'accepted' ? 'dismissed' : 'accepted', rationale: 'Tentativo di ribaltare una risoluzione' },
    });
    expect([400, 409], d(res)).toContain(res.status);
  });
});
