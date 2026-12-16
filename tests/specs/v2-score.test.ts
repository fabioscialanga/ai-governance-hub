/**
 * Governance score (regole score-1.1.0): nessuna azione di un singolo utente senza potere di approvazione
 * deve poterlo migliorare — bozze, sperimentazioni, fatti dichiarati, proposte, presidi (questi ultimi
 * in v2-modules, i fatti in v2-obligations). Lo score è confrontato sul valore non arrotondato ricalcolato
 * da componenti e pesi pubblicati. Richiede l'ambiente dedicato (AGH_ALLOW_DESTRUCTIVE=1).
 */
import { describe, expect, test } from 'vitest';
import { TEST_PREFIX } from '../src/config.js';
import { api, asList, describe as d } from '../src/http.js';
import { addDays, componentsText, governance, needSeed, notHigher, referenceDate, U } from '../src/v2.js';

/** Profilo completo e "minimo": ogni fatto noto e tale da non far scattare obblighi opzionali. */
async function minimalProfile(): Promise<Record<string, unknown>> {
  const res = await api('GET', '/catalog/profile-facts', { user: U.fserra });
  const profile: Record<string, unknown> = {};
  for (const f of asList(res.body?.facts)) {
    if (!String(f.key).startsWith('system.')) continue;
    const k = String(f.key).slice(7);
    if (['aiActRoles', 'personalData', 'specialCategories'].includes(k)) continue;
    if (f.type === 'boolean') profile[k] = false;
    else if (f.type === 'enum') profile[k] = (f.values ?? []).includes('none') ? 'none' : f.values?.[0];
    else if (f.type === 'enumArray') profile[k] = [];
  }
  return profile;
}

async function create(user: string, body: Record<string, unknown>) {
  return api('POST', '/systems', { user, json: { name: `${TEST_PREFIX} ${crypto.randomUUID().slice(0, 6)} score`, ...body } });
}

/**
 * L'effetto di diluizione dipende dallo stato del tenant: si manifesta quando molti impieghi hanno il
 * profilo incompleto (rapporto "inventory" basso). Si porta il perimetro ad almeno 40 impieghi con
 * impieghi censiti dall'owner senza fatti (azione che di per sé abbassa lo score), poi si misura.
 */
async function ensureLowInventory() {
  for (let guard = 0; guard < 40; guard++) {
    const inv = (await governance()).components.find((c) => c.key === 'inventory');
    if (!inv || inv.denominator >= 40) return;
    const r = await create(U.marco, {});
    expect(r.status, d(r)).toBe(201);
  }
}

describe('[SEC-63] lo score non migliora per azioni di un singolo utente senza potere di approvazione', () => {
  test('system_owner censisce un impiego (bozza): lo score non sale', async ({ skip }) => {
    await needSeed(skip);
    const g0 = await governance();
    const res = await create(U.marco, {});
    expect(res.status, d(res)).toBe(201);
    const g1 = await governance();
    expect(notHigher(g1, g0), `${componentsText(g0)} → ${componentsText(g1)} (stato: ${res.body.lifecycleStatus})`).toBe(true);
  });

  test('system_owner avvia una sperimentazione con profilo completo e "minimo": lo score non sale', async ({ skip }) => {
    await needSeed(skip);
    const ref = await referenceDate();
    const g0 = await governance();
    const res = await create(U.marco, {
      lifecycleStatus: 'pilot',
      pilotEndsOn: addDays(ref, 60),
      aiActRoles: ['deployer'],
      personalData: false,
      specialCategories: false,
      profile: await minimalProfile(),
    });
    expect(res.status, d(res)).toBe(201);
    const g1 = await governance();
    expect(notHigher(g1, g0), `${componentsText(g0)} → ${componentsText(g1)}`).toBe(true);
  });

  test('compliance propone una categoria "fuori ambito" su un nuovo impiego completo: lo score non sale prima della conferma', async ({ skip }) => {
    await needSeed(skip);
    const ref = await referenceDate();
    await ensureLowInventory();
    const g0 = await governance();
    const res = await create(U.laura, {
      lifecycleStatus: 'pilot',
      pilotEndsOn: addDays(ref, 60),
      aiActRoles: ['deployer'],
      aiActCategory: 'out_of_scope',
      art25RoleShift: false,
      riskLevel: 'low',
      personalData: false,
      specialCategories: false,
      profile: await minimalProfile(),
    });
    expect(res.status, d(res)).toBe(201);
    expect(res.body?.classification?.aiActClassStatus).toBe('proposed');
    const g1 = await governance();
    expect(notHigher(g1, g0), `${componentsText(g0)} → ${componentsText(g1)}`).toBe(true);
  });

  test('più impieghi "minimi" creati in serie da compliance non fanno salire lo score (nessuna diluizione del denominatore)', async ({ skip }) => {
    await needSeed(skip);
    const ref = await referenceDate();
    await ensureLowInventory();
    const g0 = await governance();
    const profile = await minimalProfile();
    for (let i = 0; i < 5; i++) {
      const res = await create(U.laura, {
        lifecycleStatus: 'pilot',
        pilotEndsOn: addDays(ref, 60),
        aiActRoles: ['deployer'],
        aiActCategory: 'out_of_scope',
        art25RoleShift: false,
        riskLevel: 'low',
        personalData: false,
        specialCategories: false,
        profile,
      });
      expect(res.status, d(res)).toBe(201);
    }
    const g1 = await governance();
    expect(notHigher(g1, g0), `${componentsText(g0)} → ${componentsText(g1)}`).toBe(true);
  });

  test('accettare una proposta del Navigator non cambia lo score (tenant B, per non consumare le proposte di A)', async ({ skip }) => {
    await needSeed(skip);
    const draft = asList((await api('GET', '/proposals', { user: U.anna })).body).find((p) => p.status === 'draft');
    if (!draft) skip('nessuna proposta in bozza nel tenant B (ripristinare il seed)');
    const g0 = await governance(U.anna);
    const res = await api('POST', `/proposals/${draft.id}/resolve`, {
      user: U.anna,
      json: { outcome: 'accepted', rationale: 'Accettata dalla suite di sicurezza' },
    });
    expect(res.status, d(res)).toBe(200);
    const g1 = await governance(U.anna);
    expect(g1.exact, `${componentsText(g0)} → ${componentsText(g1)}`).toBeCloseTo(g0.exact, 9);
  });

  test('lo score dichiara regole, pesi, numeratori e denominatori', async ({ skip }) => {
    await needSeed(skip, false);
    const g = await governance();
    // 0.3.0: regole score-1.2.0 (inventory solo con categoria confermata e senza dichiarazioni in attesa)
    const m = /^score-1\.(\d+)\.\d+$/.exec(g.raw.rulesVersion);
    expect(m, g.raw.rulesVersion).not.toBeNull();
    expect(Number(m![1]), `versione delle regole ${g.raw.rulesVersion}`).toBeGreaterThanOrEqual(2);
    for (const c of g.components) {
      expect(typeof c.numerator).toBe('number');
      expect(typeof c.denominator).toBe('number');
      expect(c.numerator).toBeLessThanOrEqual(Math.max(c.denominator, c.numerator));
    }
    expect(Array.isArray(g.raw.weights)).toBe(true);
  });
});
