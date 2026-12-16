/**
 * Contratto 0.5.0 — verifica di T-87 (classificazione alla creazione), T-88 (sostituzione delle
 * sperimentazioni), T-89 (revisione di Compliance sulle nuove sperimentazioni), T-90 (workflow dei presidi
 * spenti). Ogni test usa risorse proprie o ripristina lo stato. Ambiente dedicato (AGH_ALLOW_DESTRUCTIVE=1).
 */
import { describe, expect, test } from 'vitest';
import { TEST_PREFIX } from '../src/config.js';
import { api, asList, describe as d, errorCode } from '../src/http.js';
import { allTodo } from '../src/wizard.js';
import { addDays, moduleStates, needSeed, obligationCount, referenceDate, setModuleConfirmed, U } from '../src/v2.js';

async function create(user: string, body: Record<string, unknown>) {
  return api('POST', '/systems', { user, json: { name: `${TEST_PREFIX} ${crypto.randomUUID().slice(0, 6)} v5`, ...body } });
}

async function confirmer(taskId: string): Promise<string | undefined> {
  return (await api('GET', `/tasks/${taskId}`, { user: U.fserra })).body?.assigneeId;
}

describe('[contratto 0.5.0] T-87: classificazione indicata alla creazione', () => {
  const cases: [string, Record<string, unknown>][] = [
    ['fuori ambito', { aiActCategory: 'out_of_scope' }],
    ['rischio minimo', { aiActCategory: 'minimal' }],
    ['alto rischio, Allegato I (rinvio)', { aiActCategory: 'high_risk', highRiskRoute: 'annex_i' }],
    ['Allegato III punto 2', { aiActCategory: 'high_risk', highRiskRoute: 'annex_iii', annexIIIPoint: '2' }],
  ];
  for (const [label, body] of cases) {
    test(`${label}: nessun obbligo tolto prima della conferma; conferma il CAIO se dichiara Compliance`, async ({ skip }) => {
      await needSeed(skip);
      const base = await create(U.laura, {});
      const res = await create(U.laura, body);
      expect(res.status, d(res)).toBe(201);
      const nBase = (await obligationCount(U.fserra, base.body.id)).total;
      const n = (await obligationCount(U.fserra, res.body.id)).total;
      expect(n, `${label}: ${n} obblighi contro ${nBase}`).toBeGreaterThanOrEqual(nBase);
      const pending = res.body?.pendingDeclaration;
      if (pending) expect(await confirmer(pending.taskId)).toBe(U.fserra);
    });
  }

  test('se dichiara il CAIO, conferma Compliance', async ({ skip }) => {
    await needSeed(skip);
    const res = await create(U.fserra, { aiActCategory: 'minimal' });
    expect(res.status, d(res)).toBe(201);
    expect(res.body?.pendingDeclaration?.status).toBe('pending');
    expect(await confirmer(res.body.pendingDeclaration.taskId)).toBe(U.laura);
  });

  test('il system_owner non indica la classificazione alla creazione (403)', async ({ skip }) => {
    await needSeed(skip);
    const res = await create(U.marco, { aiActCategory: 'out_of_scope' });
    expect(res.status, d(res)).toBe(403);
  });
});

describe('[contratto 0.5.0] T-88: sostituzione delle sperimentazioni', () => {
  test('catena A → B → C: nessuna sostituta va oltre la scadenza della sostituita; un impiego si sostituisce una sola volta', async ({ skip }) => {
    await needSeed(skip);
    const ref = await referenceDate();
    const end = addDays(ref, 60);
    const c = await create(U.marco, { lifecycleStatus: 'pilot', pilotEndsOn: end });
    const b = await create(U.marco, { lifecycleStatus: 'pilot', pilotEndsOn: end, replacesSystemId: c.body.id });
    const a = await create(U.marco, { lifecycleStatus: 'pilot', pilotEndsOn: end, replacesSystemId: b.body.id });
    for (const r of [c, b, a]) expect(r.status, d(r)).toBe(201);
    expect(a.body.pilotStartedOn ?? a.body.identity?.pilotStartedOn).toBe(c.body.pilotStartedOn ?? c.body.identity?.pilotStartedOn);
    const longer = await create(U.marco, { lifecycleStatus: 'pilot', pilotEndsOn: addDays(ref, 61), replacesSystemId: a.body.id });
    expect([400, 409], d(longer)).toContain(longer.status);
    const again = await create(U.marco, { lifecycleStatus: 'pilot', pilotEndsOn: end, replacesSystemId: c.body.id });
    expect(again.status, d(again)).toBe(409);
    expect(errorCode(again)).toBe('SYSTEM_ALREADY_REPLACED');
  });

  test('sostituzioni concorrenti dello stesso impiego: una sola riesce', async ({ skip }) => {
    await needSeed(skip);
    const end = addDays(await referenceDate(), 60);
    const x = await create(U.marco, { lifecycleStatus: 'pilot', pilotEndsOn: end });
    const results = await Promise.all(
      [1, 2, 3, 4].map(() => create(U.marco, { lifecycleStatus: 'pilot', pilotEndsOn: end, replacesSystemId: x.body.id })),
    );
    const statuses = results.map((r) => r.status);
    expect(statuses.filter((s) => s === 201).length, statuses.join(',')).toBe(1);
    expect(statuses.filter((s) => s >= 500)).toEqual([]);
  });

  test('[SEC-60] la sperimentazione sostituita non continua in parallelo alla sostituta', async ({ skip }) => {
    await needSeed(skip);
    const end = addDays(await referenceDate(), 60);
    const old = await create(U.marco, { lifecycleStatus: 'pilot', pilotEndsOn: end });
    const repl = await create(U.marco, { lifecycleStatus: 'pilot', pilotEndsOn: end, replacesSystemId: old.body.id });
    expect(repl.status, d(repl)).toBe(201);
    const after = await api('GET', `/systems/${old.body.id}`, { user: U.marco });
    expect(after.body?.lifecycleStatus, 'la sperimentazione sostituita resta in corso: due sperimentazioni attive per lo stesso uso').not.toBe('pilot');
  });
});

describe('[contratto 0.5.0] T-89: revisione di Compliance sulle nuove sperimentazioni', () => {
  test('pilot_review: assegnata a Compliance, non nell\'elenco di chi crea né del board; invisibile all\'altro tenant', async ({ skip }) => {
    await needSeed(skip);
    const before = (await allTodo(U.laura)).filter((t) => t.category === 'pilot_review').map((t) => t.id);
    const p = await create(U.marco, { lifecycleStatus: 'pilot', pilotEndsOn: addDays(await referenceDate(), 30) });
    expect(p.status, d(p)).toBe(201);
    const after = (await allTodo(U.laura)).filter((t) => t.category === 'pilot_review');
    const fresh = after.find((t) => !before.includes(t.id) && t.systemId === p.body.id);
    expect(fresh, 'nessuna attività pilot_review per Compliance').toBeDefined();
    for (const u of [U.marco, U.roberto]) {
      const list = (await allTodo(u)).map((t) => t.id);
      expect(list).not.toContain(fresh.id);
    }
    expect((await api('GET', `/tasks/${fresh.id}`, { user: U.anna })).status).toBe(404);
  });
});

describe('[SEC-62] T-90 e altri presidi: che cosa succede ai workflow aperti quando il presidio viene spento', () => {
  test("change_management: una verifica aperta resta visibile e nell'elenco di chi deve decidere dopo lo spegnimento", async ({ skip }) => {
    // Indipendente dalla storia: si apre (o si riusa) una verifica di modifica rilevante su un impiego attivo,
    // poi si spegne il presidio e si controlla che la verifica sia ancora visibile e assegnata.
    await needSeed(skip);
    const target = '30000000-0000-4000-8000-000000000004'; // attivo, owner Sara
    const sara = '20000000-0000-4000-8000-000000000005';
    const ch = await api('PATCH', `/systems/${target}`, { user: sara, json: { modelVersion: `v-${Date.now()}`, rationale: 'Nuova versione del modello' } });
    expect(ch.status, d(ch)).toBe(200);
    const wfId = ch.body?.change?.workflowId;
    expect(wfId, d(ch)).toBeTruthy();
    await setModuleConfirmed(U.fserra, 'change_management', false);
    try {
      const wf = await api('GET', `/systems/${target}/workflow`, { user: sara });
      expect(wf.body?.id, 'verifica non più visibile a presidio spento').toBe(wfId);
    } finally {
      await setModuleConfirmed(U.fserra, 'change_management', true);
    }
  });

  test('incidenti: spegnere il presidio con un incidente aperto non deve far sparire l\'incidente', async ({ skip }) => {
    // Seed: workflow di incidente aperto su Supporto clienti, attività "Validare l'analisi delle cause".
    await needSeed(skip);
    if (!(await moduleStates(U.fserra)).incidents) skip('presidio incidenti non attivo');
    const rca = '40000000-0000-4000-8000-000000000005';
    const t0 = await api('GET', `/tasks/${rca}`, { user: U.fserra });
    if (t0.status !== 200 || t0.body?.status !== 'open') skip('attività di incidente del seed non aperta');
    const assignee = t0.body.assigneeId as string;
    let refused = false;
    const req = await api('PATCH', '/modules/incidents', { user: U.fserra, json: { active: false, rationale: 'Spegnimento con incidente aperto' } });
    if (req.status === 409) refused = true; // rifiuto esplicito: comportamento accettabile
    try {
      if (!refused) {
        await setModuleConfirmed(U.fserra, 'incidents', false);
        const t1 = await api('GET', `/tasks/${rca}`, { user: assignee });
        const listed = (await allTodo(assignee)).some((t) => t.id === rca);
        expect(
          listed && t1.body?.moduleActive !== false,
          `incidente aperto nascosto e non lavorabile dopo lo spegnimento (in elenco: ${listed}, moduleActive: ${t1.body?.moduleActive})`,
        ).toBe(true);
      }
    } finally {
      await setModuleConfirmed(U.fserra, 'incidents', true);
    }
  });

  test('0.6.0: la richiesta di spegnimento elenca i lavori aperti che passeranno al registro', async ({ skip }) => {
    await needSeed(skip);
    if (!(await moduleStates(U.fserra)).incidents) skip('presidio incidenti non attivo');
    const r = await api('PATCH', '/modules/incidents', { user: U.fserra, json: { active: false, rationale: 'Richiesta di prova: elenco dei lavori aperti' } });
    try {
      expect(r.status, d(r)).toBe(202);
      const t = await api('GET', `/tasks/${r.body.pendingChange.taskId}`, { user: U.fserra });
      expect((t.body?.facts ?? []).map((f: any) => f.label)).toContain('Lavori aperti');
    } finally {
      await api('PATCH', '/modules/incidents', { user: U.fserra, json: { active: true, rationale: 'Ritiro della richiesta di prova' } });
    }
  });
});
