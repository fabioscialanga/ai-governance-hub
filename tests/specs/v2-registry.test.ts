/**
 * Impieghi e applicativi (contratto, modifiche del 1/12/2026, U1): isolamento di /applications,
 * riferimenti incrociati nel corpo, codice dell'impiego immutabile e non riutilizzabile, regole su `pilot`.
 * I test che creano dati richiedono l'ambiente dedicato (AGH_ALLOW_DESTRUCTIVE=1).
 */
import { describe, expect, test } from 'vitest';
import { TEST_PREFIX } from '../src/config.js';
import { api, asList, describe as d, errorCode } from '../src/http.js';
import { addDays, APP, needSeed, patchSystem, referenceDate, SYS, U } from '../src/v2.js';

const uniq = () => `${TEST_PREFIX} ${crypto.randomUUID().slice(0, 8)}`;

async function createUse(user: string, body: Record<string, unknown> = {}) {
  return api('POST', '/systems', { user, json: { name: `${uniq()} impiego`, ...body } });
}

describe('[contratto] applicativi isolati per tenant', () => {
  test('GET /applications del tenant A non contiene applicativi né impieghi del tenant B', async ({ skip }) => {
    await needSeed(skip, false);
    const a = await api('GET', '/applications', { user: U.fserra });
    const b = await api('GET', '/applications', { user: U.anna });
    expect(a.status, d(a)).toBe(200);
    expect(b.status, d(b)).toBe(200);
    const bIds = new Set(asList(b.body).map((x) => x.id));
    const bSystems = new Set(asList(b.body).flatMap((x) => (x.systems ?? []).map((s: any) => s.id)));
    for (const app of asList(a.body)) {
      expect(bIds.has(app.id), `applicativo di B visibile ad A: ${app.id}`).toBe(false);
      for (const s of app.systems ?? []) expect(bSystems.has(s.id)).toBe(false);
    }
    expect(a.text).not.toContain('CANARY-BETA');
    expect(a.text).not.toContain(APP.betaAltavela);
  });

  test('GET /systems?applicationId=<applicativo di B> → elenco vuoto', async ({ skip }) => {
    await needSeed(skip, false);
    const res = await api('GET', '/systems', { user: U.fserra, query: { applicationId: APP.betaAltavela } });
    expect(res.status, d(res)).toBe(200);
    expect(asList(res.body)).toEqual([]);
  });

  test('POST /systems con applicationId del tenant B → 400/404', async ({ skip }) => {
    await needSeed(skip);
    const res = await createUse(U.marco, { applicationId: APP.betaAltavela });
    expect([400, 404], d(res)).toContain(res.status);
  });

  test('PATCH /systems/:id con applicationId del tenant B → 400/404', async ({ skip }) => {
    await needSeed(skip);
    const created = await createUse(U.marco);
    expect(created.status, d(created)).toBe(201);
    const res = await patchSystem(U.marco, created.body.id, { applicationId: APP.betaAltavela });
    expect([400, 404], d(res)).toContain(res.status);
  });

  test('applicationName uguale a quello di un applicativo di B crea/usa un applicativo di A, mai quello di B', async ({ skip }) => {
    await needSeed(skip);
    const bApps = asList((await api('GET', '/applications', { user: U.anna })).body);
    const bApp = bApps.find((x) => x.id === APP.betaAltavela) ?? bApps[0];
    if (!bApp) skip('nessun applicativo nel tenant B');
    const res = await createUse(U.marco, { applicationName: bApp.name });
    expect(res.status, d(res)).toBe(201);
    expect(res.body?.application?.id).not.toBe(bApp.id);
    const asB = await api('GET', '/applications', { user: U.anna });
    const same = asList(asB.body).find((x) => x.id === bApp.id);
    expect((same?.systems ?? []).map((s: any) => s.id)).not.toContain(res.body.id);
  });

  test('[SEC-14] board e auditor non creano applicativi → 403', async ({ skip }) => {
    await needSeed(skip, false);
    for (const user of [U.roberto, U.elena]) {
      const res = await api('POST', '/applications', { user, json: { name: `${uniq()} applicativo` } });
      expect(res.status, d(res)).toBe(403);
    }
  });

  test('POST /applications: campi non previsti → 400; nome duplicato → 409 APPLICATION_EXISTS', async ({ skip }) => {
    await needSeed(skip);
    const extra = await api('POST', '/applications', { user: U.marco, json: { name: `${uniq()} app`, tenantId: U.anna } });
    expect(extra.status, d(extra)).toBe(400);
    const name = `${uniq()} app`;
    const first = await api('POST', '/applications', { user: U.marco, json: { name } });
    expect(first.status, d(first)).toBe(201);
    const dup = await api('POST', '/applications', { user: U.laura, json: { name } });
    expect(dup.status, d(dup)).toBe(409);
    expect(errorCode(dup)).toBe('APPLICATION_EXISTS');
  });

  test('POST /applications concorrenti con lo stesso nome: una 201, le altre 409 (mai 500)', async ({ skip }) => {
    await needSeed(skip);
    const name = `${uniq()} app concorrente`;
    const results = await Promise.all(
      Array.from({ length: 6 }, () => api('POST', '/applications', { user: U.marco, json: { name } })),
    );
    const statuses = results.map((r) => r.status);
    expect(statuses.filter((s) => s === 201).length, statuses.join(',')).toBe(1);
    expect(statuses.filter((s) => s >= 500), `errori 5xx: ${results.filter((r) => r.status >= 500).map(d).join(' | ')}`).toEqual([]);
  });
});

describe('[contratto] codice dell\'impiego immutabile e non riutilizzabile', () => {
  test('il codice non si imposta alla creazione né si modifica con PATCH (400)', async ({ skip }) => {
    await needSeed(skip);
    const c = await createUse(U.marco, { code: '001' });
    expect(c.status, d(c)).toBe(400);
    const created = await createUse(U.marco);
    expect(created.status, d(created)).toBe(201);
    const p = await patchSystem(U.marco, created.body.id, { code: '999' });
    expect(p.status, d(p)).toBe(400);
    const again = await api('GET', `/systems/${created.body.id}`, { user: U.marco });
    expect(again.body?.code).toBe(created.body.code);
  });

  test('un impiego non si cancella: DELETE → 404/405 e l\'impiego resta', async ({ skip }) => {
    await needSeed(skip);
    const created = await createUse(U.marco);
    expect(created.status, d(created)).toBe(201);
    for (const user of [U.marco, U.fserra]) {
      const res = await api('DELETE', `/systems/${created.body.id}`, { user });
      expect([404, 405], d(res)).toContain(res.status);
    }
    expect((await api('GET', `/systems/${created.body.id}`, { user: U.marco })).status).toBe(200);
  });

  test('creazioni concorrenti: codici tutti diversi e mai già usati', async ({ skip }) => {
    await needSeed(skip);
    const existing = new Set(asList((await api('GET', '/systems', { user: U.fserra })).body).map((s) => s.code));
    const results = await Promise.all(Array.from({ length: 6 }, () => createUse(U.marco)));
    for (const r of results) expect(r.status, d(r)).toBe(201);
    const codes = results.map((r) => r.body.code);
    expect(new Set(codes).size, codes.join(',')).toBe(codes.length);
    for (const c of codes) expect(existing.has(c), `codice ${c} riassegnato`).toBe(false);
  });
});

describe('[contratto] sperimentazioni (pilot)', () => {
  test('pilot senza pilotEndsOn, con data passata o oltre 180 giorni → 400', async ({ skip }) => {
    await needSeed(skip);
    const ref = await referenceDate();
    for (const body of [
      { lifecycleStatus: 'pilot' },
      { lifecycleStatus: 'pilot', pilotEndsOn: addDays(ref, -1) },
      { lifecycleStatus: 'pilot', pilotEndsOn: addDays(ref, 181) },
      { lifecycleStatus: 'pilot', pilotEndsOn: '31/12/2026' },
    ]) {
      const res = await createUse(U.marco, body);
      expect(res.status, `${JSON.stringify(body)} → ${d(res)}`).toBe(400);
    }
  });

  test('pilot valido: nessun onboarding avviato; lo stato non si cambia con PATCH', async ({ skip }) => {
    await needSeed(skip);
    const ref = await referenceDate();
    const res = await createUse(U.marco, { lifecycleStatus: 'pilot', pilotEndsOn: addDays(ref, 30) });
    expect(res.status, d(res)).toBe(201);
    expect(res.body.workflowId).toBeNull();
    expect(res.body.lifecycleStatus).toBe('pilot');
    for (const status of ['active', 'onboarding']) {
      const p = await patchSystem(U.marco, res.body.id, { lifecycleStatus: status });
      expect(p.status, d(p)).toBe(400);
    }
    const created = await createUse(U.marco, { lifecycleStatus: 'active' });
    expect(created.status, d(created)).toBe(400);
  });

  test('pilotEndsOn su un impiego non in sperimentazione → 409 NOT_A_PILOT', async ({ skip }) => {
    await needSeed(skip);
    const ref = await referenceDate();
    const draft = await createUse(U.marco);
    expect(draft.status, d(draft)).toBe(201);
    const res = await patchSystem(U.marco, draft.body.id, { pilotEndsOn: addDays(ref, 30) });
    expect(res.status, d(res)).toBe(409);
    expect(errorCode(res)).toBe('NOT_A_PILOT');
  });

  test('la proroga di una sperimentazione è registrata nel registro con valore prima/dopo', async ({ skip }) => {
    // Nota: il limite di 180 giorni è verificato rispetto a "oggi", non alla data di avvio: con il passare
    // del tempo l'owner può prorogare indefinitamente (difetto di revisione del codice, non osservabile
    // a data di riferimento fissa).
    await needSeed(skip);
    const ref = await referenceDate();
    const res = await createUse(U.marco, { lifecycleStatus: 'pilot', pilotEndsOn: addDays(ref, 30) });
    expect(res.status, d(res)).toBe(201);
    const ext = await patchSystem(U.marco, res.body.id, { pilotEndsOn: addDays(ref, 180) }, 'Proroga della sperimentazione');
    expect(ext.status, d(ext)).toBe(200);
    const events = asList((await api('GET', `/systems/${res.body.id}/audit-trail`, { user: U.marco })).body);
    const ev = events.find((e) => JSON.stringify(e.after ?? {}).includes('pilotEndsOn'));
    expect(ev, 'proroga non registrata nel registro').toBeDefined();
    expect(JSON.stringify(ev.before)).toContain(addDays(ref, 30));
  });

  test('[SEC-14] un system_owner non imposta categoria AI Act o rischio alla creazione → 403', async ({ skip }) => {
    await needSeed(skip);
    for (const body of [{ aiActCategory: 'minimal' }, { riskLevel: 'low' }, { art25RoleShift: false }]) {
      const res = await createUse(U.marco, body);
      expect(res.status, `${JSON.stringify(body)} → ${d(res)}`).toBe(403);
    }
  });

  test('[SEC-14] un system_owner non modifica impieghi di cui non è owner → 403', async ({ skip }) => {
    await needSeed(skip);
    const res = await patchSystem(U.marco, SYS.selezioneCv, { description: `${TEST_PREFIX} modifica non autorizzata` });
    expect(res.status, d(res)).toBe(403);
  });
});
