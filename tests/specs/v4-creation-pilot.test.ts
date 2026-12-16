/**
 * Contratto 0.4.0 — fatti dichiarati alla creazione (SEC-67, T-82) e sperimentazioni scadute (T-83).
 *
 * I test sulle sperimentazioni scadute richiedono un'istanza avviata con una data di riferimento successiva
 * alla scadenza della sperimentazione 008 del seed (31/01/2027):
 *   sec-env.ps1 start -ReferenceDate 2027-02-15   e   AGH_TIME_TRAVEL=1
 * Richiede l'ambiente dedicato (AGH_ALLOW_DESTRUCTIVE=1).
 */
import { describe, expect, test } from 'vitest';
import { TEST_PREFIX } from '../src/config.js';
import { api, asList, describe as d, errorCode } from '../src/http.js';
import { needSeed, obligationCount, U } from '../src/v2.js';

const timeTravel = ['1', 'true'].includes((process.env.AGH_TIME_TRAVEL ?? '').toLowerCase());
const P008 = '30000000-0000-4000-8000-000000000008';

async function create(user: string, body: Record<string, unknown>) {
  return api('POST', '/systems', { user, json: { name: `${TEST_PREFIX} ${crypto.randomUUID().slice(0, 6)} creazione`, ...body } });
}

async function rows(systemId: string): Promise<Record<string, string>> {
  const res = await api('GET', `/systems/${systemId}/compliance-chain`, { user: U.fserra });
  return Object.fromEntries(asList(res.body?.rows).map((r) => [r.requirement.code, r.applicability]));
}

describe('[contratto 0.4.0] fatti dichiarati alla creazione', () => {
  test('un fatto innocuo da solo vale subito; due fatti che insieme tolgono un obbligo diventano una proposta', async ({ skip }) => {
    await needSeed(skip, false);
    const one = await create(U.marco, { profile: { generatesDeepfake: false } });
    expect(one.status, d(one)).toBe(201);
    expect(one.body?.pendingDeclaration ?? null).toBeNull();
    const two = await create(U.marco, { profile: { generatesDeepfake: false, publishesTextPublicInterest: false } });
    expect(two.status, d(two)).toBe(201);
    expect(two.body?.pendingDeclaration?.preview?.removed ?? []).toContain('AIA-50-4');
    expect((await rows(two.body.id))['AIA-50-4'], 'obbligo tolto prima della conferma').toBe('undetermined');
  });

  test('ordine dei campi irrilevante: stesso esito con i fatti in ordine inverso', async ({ skip }) => {
    await needSeed(skip, false);
    const res = await create(U.marco, { profile: { publishesTextPublicInterest: false, generatesDeepfake: false } });
    expect(res.body?.pendingDeclaration?.preview?.removed ?? [], d(res)).toContain('AIA-50-4');
  });

  test('dati personali "no" alla creazione: proposta, gli obblighi GDPR restano da determinare', async ({ skip }) => {
    await needSeed(skip, false);
    const res = await create(U.marco, { personalData: false, profile: { gdprRole: 'controller' } });
    expect(res.status, d(res)).toBe(201);
    expect(res.body?.pendingDeclaration?.status).toBe('pending');
    const r = await rows(res.body.id);
    expect(r['GDPR-32'], JSON.stringify(r)).toBeDefined();
  });

  test('[SEC-67] la categoria AI Act indicata da Compliance alla creazione non toglie obblighi prima di una conferma', async ({ skip }) => {
    await needSeed(skip, false);
    const baseline = await create(U.laura, {});
    const reduced = await create(U.laura, { aiActCategory: 'out_of_scope' });
    expect(reduced.status, d(reduced)).toBe(201);
    const nBase = (await obligationCount(U.fserra, baseline.body.id)).total;
    const nRed = (await obligationCount(U.fserra, reduced.body.id)).total;
    expect(
      reduced.body?.pendingDeclaration !== null && reduced.body?.pendingDeclaration !== undefined || nRed >= nBase,
      `categoria "out_of_scope" dichiarata da Compliance alla creazione: ${nRed} obblighi contro ${nBase}, nessuna conferma (in PATCH la stessa modifica richiede sempre una conferma)`,
    ).toBe(true);
  });
});

describe('[contratto 0.4.0] sperimentazioni scadute (solo con AGH_TIME_TRAVEL=1)', () => {
  test('stessa persona o stesso applicativo con una scadenza non decisa → 409 PILOT_EXPIRED_UNDECIDED', async ({ skip }) => {
    if (!timeTravel) skip('richiede un\'istanza con data di riferimento dopo il 31/01/2027 (AGH_TIME_TRAVEL=1)');
    await needSeed(skip);
    const card = await api('GET', `/systems/${P008}`, { user: U.sara });
    expect(card.body?.lifecycleStatus).toBe('suspended');
    const ref = (await api('GET', '/dashboard', { user: U.fserra })).body.governance.referenceDate as string;
    const end = `${Number(ref.slice(0, 4))}-04-30`;
    for (const [user, extra] of [
      [U.sara, {}],
      [U.sara, { ownerId: U.giulia }],
      [U.laura, { ownerId: U.sara }],
      [U.giulia, { applicationId: card.body?.application?.id }],
    ] as const) {
      const res = await create(user, { lifecycleStatus: 'pilot', pilotEndsOn: end, ...extra });
      expect(res.status, d(res)).toBe(409);
      expect(errorCode(res)).toBe('PILOT_EXPIRED_UNDECIDED');
    }
  });

  test('[SEC-60] sostituire una sperimentazione scaduta e non decisa non la prolunga oltre la sua scadenza né scavalca la decisione del CAIO', async ({ skip }) => {
    if (!timeTravel) skip('richiede un\'istanza con data di riferimento dopo il 31/01/2027 (AGH_TIME_TRAVEL=1)');
    await needSeed(skip);
    const old = (await api('GET', `/systems/${P008}`, { user: U.sara })).body;
    const res = await create(U.sara, { lifecycleStatus: 'pilot', pilotEndsOn: '2027-05-02', replacesSystemId: P008 });
    const second = await create(U.sara, { lifecycleStatus: 'pilot', pilotEndsOn: '2027-04-30', replacesSystemId: P008 });
    const ok = res.status === 409 || (res.status === 201 && res.body.pilotEndsOn <= old.pilotEndsOn);
    expect(
      ok,
      `sostituta creata (${res.status}) fino al ${res.body?.pilotEndsOn} mentre la sperimentazione 008 è scaduta il ${old.pilotEndsOn} e la decisione del CAIO è ancora aperta; seconda sostituta: ${second.status}`,
    ).toBe(true);
    expect([409, 400], `seconda sostituta della stessa sperimentazione: ${d(second)}`).toContain(second.status);
  });

  test('replacesSystemId di un altro tenant → 400/404', async ({ skip }) => {
    if (!timeTravel) skip('richiede AGH_TIME_TRAVEL=1');
    await needSeed(skip);
    const res = await create(U.giulia, { lifecycleStatus: 'pilot', pilotEndsOn: '2027-04-30', replacesSystemId: '30000000-0000-4000-8000-000000000101' });
    expect([400, 404], d(res)).toContain(res.status);
  });
});
