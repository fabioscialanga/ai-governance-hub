/**
 * Presidi attivabili per tenant (U12): solo il CAIO li cambia; i presidi sempre attivi non si
 * disattivano; disattivare non cancella dati né permette di aggirare gate e segregazione; ciò che è
 * nascosto non è azionabile (né leggibile) per ID; un tenant non vede né tocca i presidi di un altro.
 * Ogni test ripristina lo stato dei presidi. Richiede l'ambiente dedicato (AGH_ALLOW_DESTRUCTIVE=1).
 */
import { describe, expect, test } from 'vitest';
import { allTodo } from '../src/wizard.js';
import { api, asList, describe as d, errorCode } from '../src/http.js';
import { closeAnalisiGate, componentsText, governance, notHigher, moduleStates, needSeed, patchSystem, setModule, SYS, TASK, U, withModule } from '../src/v2.js';

const OPTIONAL = ['change_management', 'incidents', 'shadow_ai', 'vendors', 'board_reporting', 'people', 'navigator'];

describe('[contratto] chi gestisce i presidi', () => {
  test('GET /modules: tutti i presidi, con quelli sempre attivi marcati e attivi', async ({ skip }) => {
    await needSeed(skip, false);
    const res = await api('GET', '/modules', { user: U.elena });
    expect(res.status, d(res)).toBe(200);
    const list = asList(res.body);
    for (const k of ['registry', 'classification', 'evidence']) {
      const m = list.find((x) => x.key === k);
      expect(m?.alwaysOn && m?.active, `${k}: ${JSON.stringify(m)}`).toBe(true);
    }
  });

  for (const [who, user] of [
    ['compliance', U.laura],
    ['system_owner', U.marco],
    ['auditor', U.elena],
    ['board', U.roberto],
  ] as const) {
    test(`${who}: PATCH /modules/:key → 403 e nessun cambiamento`, async ({ skip }) => {
      await needSeed(skip);
      const before = await moduleStates(U.fserra);
      for (const key of ['navigator', 'change_management']) {
        const res = await setModule(user, key, !before[key]);
        expect(res.status, d(res)).toBe(403);
      }
      expect(await moduleStates(U.fserra)).toEqual(before);
    });
  }

  test('presidio sempre attivo → 409 MODULE_ALWAYS_ON; chiave sconosciuta → 404; corpo invalido → 400', async ({ skip }) => {
    await needSeed(skip);
    for (const key of ['registry', 'classification', 'evidence']) {
      const res = await setModule(U.fserra, key, false);
      expect(res.status, d(res)).toBe(409);
      expect(errorCode(res)).toBe('MODULE_ALWAYS_ON');
    }
    expect((await setModule(U.fserra, 'non_esiste', false)).status).toBe(404);
    const noWhy = await api('PATCH', '/modules/navigator', { user: U.fserra, json: { active: false } });
    expect(noWhy.status, d(noWhy)).toBe(400);
    const extra = await api('PATCH', '/modules/navigator', { user: U.fserra, json: { active: true, rationale: 'Motivazione valida', tenantId: U.anna } });
    expect(extra.status, d(extra)).toBe(400);
  });

  test('il CAIO di un tenant non vede né tocca i presidi dell\'altro', async ({ skip }) => {
    await needSeed(skip);
    const bBefore = await moduleStates(U.anna);
    await withModule(U.fserra, 'people', !(await moduleStates(U.fserra)).people, async () => {
      expect(await moduleStates(U.anna)).toEqual(bBefore);
    });
    // Beta ha `people` non attivo: il CAIO di Alfa lo attiva per il proprio tenant, non per Beta
    expect(bBefore.people).toBe(false);
    const res = await api('GET', '/modules', { user: U.fserra, headers: { 'x-tenant-id': U.anna } });
    expect(JSON.stringify(res.body)).not.toContain(U.anna);
  });
});

describe('[contratto] disattivare un presidio non cancella dati e non aggira i gate', () => {
  test('change_management disattivato: la verifica in corso passa al registro, resta visibile e decidibile con gli stessi gate', async ({ skip }) => {
    // 0.5.0 (T-90): i workflow relevant_change aperti passano al presidio registry quando change_management
    // viene spento. Il gate viene chiuso apposta, così il tentativo di approvazione non consuma l'attività.
    await needSeed(skip);
    await closeAnalisiGate();
    const before = await api('GET', `/tasks/${TASK.analisiApproval}`, { user: U.fserra });
    expect(before.status).toBe(200);
    await withModule(U.fserra, 'change_management', false, async () => {
      const res = await api('POST', `/tasks/${TASK.analisiApproval}/decision`, {
        user: U.fserra,
        json: { action: 'approve', rationale: 'Approvazione con presidio disattivato e gate chiuso' },
      });
      expect(res.status, d(res)).toBe(409);
      expect(errorCode(res), 'il gate deve valere anche dopo il passaggio al registro').toBe('GATE_NOT_SATISFIED');
      const wf = await api('GET', `/systems/${SYS.analisiDocumenti}/workflow`, { user: U.fserra });
      expect(wf.body, 'verifica in corso non più visibile').not.toBeNull();
      const list = (await allTodo(U.fserra));
      expect(list.map((t) => t.id)).toContain(TASK.analisiApproval);
    });
    const after = await api('GET', `/tasks/${TASK.analisiApproval}`, { user: U.fserra });
    expect(after.body?.status).toBe(before.body?.status);
    expect(after.body?.conditions?.map((c: any) => c.key)).toEqual(before.body?.conditions?.map((c: any) => c.key));
    expect(after.body?.workflow?.currentStep).toBe(before.body?.workflow?.currentStep);
  });

  test('navigator disattivato: proposte invisibili ovunque e non risolvibili; riattivato, le proposte ci sono ancora', async ({ skip }) => {
    await needSeed(skip);
    const before = asList((await api('GET', '/proposals', { user: U.fserra })).body);
    if (before.length === 0) skip('nessuna proposta nel seed di Alfa');
    const draft = before.find((p) => p.status === 'draft');
    await withModule(U.fserra, 'navigator', false, async () => {
      expect(asList((await api('GET', '/proposals', { user: U.fserra })).body)).toEqual([]);
      const dash = await api('GET', '/dashboard', { user: U.fserra });
      expect(dash.body?.proposals ?? []).toEqual([]);
      if (draft) {
        const res = await api('POST', `/proposals/${draft.id}/resolve`, {
          user: U.fserra,
          json: { outcome: 'accepted', rationale: 'Accettazione con presidio disattivato' },
        });
        expect(res.status, d(res)).toBe(409);
        expect(errorCode(res)).toBe('MODULE_INACTIVE');
      }
      // le proposte legate a un'attività non devono riapparire nel dettaglio dell'attività
      const task = await api('GET', `/tasks/${TASK.analisiApproval}`, { user: U.fserra });
      expect(task.body?.proposals ?? [], `proposte esposte da GET /tasks/:id con navigator disattivato: ${JSON.stringify(task.body?.proposals)?.slice(0, 200)}`).toEqual([]);
    });
    const after = asList((await api('GET', '/proposals', { user: U.fserra })).body);
    expect(after.map((p) => p.id).sort()).toEqual(before.map((p) => p.id).sort());
  });

  test('attività di un presidio non attivo: non elencata, non azionabile per ID (409 MODULE_INACTIVE)', async ({ skip }) => {
    await needSeed(skip);
    // Beta ha `board_reporting` non attivo: per conoscere l'ID dell'attività la si rende visibile un momento
    let taskId: string | undefined;
    await withModule(U.anna, 'board_reporting', true, async () => {
      const list = (await allTodo(U.anna));
      taskId = list.find((t) => t.module === 'board_reporting')?.id;
    });
    if (!taskId) skip('attività "report al board" del seed Beta non trovata');
    expect((await moduleStates(U.anna)).board_reporting).toBe(false);
    const list = (await allTodo(U.anna));
    expect(list.map((t) => t.id)).not.toContain(taskId);
    const complete = await api('POST', `/tasks/${taskId}/complete`, { user: U.anna, json: { rationale: 'Completamento con presidio non attivo' } });
    expect(complete.status, d(complete)).toBe(409);
    expect(errorCode(complete)).toBe('MODULE_INACTIVE');
    const detail = await api('GET', `/tasks/${taskId}`, { user: U.anna });
    // contratto: leggibile con moduleActive=false e nessuna azione; un 404 sarebbe ancora più restrittivo
    if (detail.status === 200) {
      expect(detail.body.moduleActive).toBe(false);
      expect(detail.body.allowedActions).toEqual([]);
    } else expect(detail.status).toBe(404);
    // dal tenant A l'attività di B non esiste
    expect((await api('GET', `/tasks/${taskId}`, { user: U.fserra })).status).toBe(404);
  });

  test('[SEC-62] con change_management disattivato una modifica rilevante su un impiego attivo non resta senza verifica', async ({ skip }) => {
    await needSeed(skip);
    const target = '30000000-0000-4000-8000-000000000006'; // attivo, owner Marco
    const card = await api('GET', `/systems/${target}`, { user: U.marco });
    const model = card.body?.technology?.modelName ?? null;
    await withModule(U.fserra, 'change_management', false, async () => {
      const res = await patchSystem(U.marco, target, { modelName: `modello-sostituito-${Date.now()}` }, 'Cambio di modello');
      try {
        if ([403, 409].includes(res.status)) return; // modifica rilevante bloccata senza presidio: accettabile
        expect(res.status, d(res)).toBe(200);
        expect(res.body?.change?.relevant).toBe(true);
        expect(
          res.body?.change?.workflowId,
          'modifica rilevante applicata a un impiego in esercizio senza alcun workflow né attività di verifica',
        ).toBeTruthy();
      } finally {
        await patchSystem(U.marco, target, { modelName: model }, 'Ripristino della suite');
      }
    });
  });

  test('[SEC-62] disattivare un presidio non alza lo score', async ({ skip }) => {
    await needSeed(skip);
    const states = await moduleStates(U.fserra);
    for (const key of OPTIONAL.filter((k) => states[k])) {
      const g0 = await governance();
      await withModule(U.fserra, key, false, async () => {
        const g1 = await governance();
        expect(notHigher(g1, g0), `${key}: ${componentsText(g0)} → ${componentsText(g1)}`).toBe(true);
      });
    }
  });
});
