/**
 * Gate e decisioni: approve con condizioni non soddisfatte → 409 GATE_NOT_SATISFIED;
 * motivazione obbligatoria; le condizioni non si dichiarano dal client.
 * Requisiti: contratto §Attività e decisioni, regola 2; SEC-16, SEC-17, SEC-18.
 */
import { describe, expect, test } from 'vitest';
import { config } from '../src/config.js';
import { api, describe as d, errorCode } from '../src/http.js';
import { tenantAData, userWithRole } from '../src/fixtures.js';

const ACTIONS = ['approve', 'request_integration', 'approve_with_conditions', 'restrict_scope', 'suspend'];

interface GateTask {
  taskId: string;
  user: string;
  unmetKeys: string[];
  detail: any;
}

let gateTaskPromise: Promise<GateTask | undefined> | undefined;
function gateTask(): Promise<GateTask | undefined> {
  return (gateTaskPromise ??= (async () => {
    const candidates: { id: string; owner: string }[] = [];
    if (config.gateTaskId && config.gateUser) candidates.push({ id: config.gateTaskId, owner: config.gateUser });
    else candidates.push(...(await tenantAData()).tasks.filter((t) => t.filter === 'todo'));
    let fallback: GateTask | undefined;
    for (const c of candidates) {
      const res = await api('GET', `/tasks/${c.id}`, { user: c.owner });
      if (res.status !== 200) continue;
      const conditions: any[] = Array.isArray(res.body?.conditions) ? res.body.conditions : [];
      const unmet = conditions.filter((x) => x?.satisfied === false);
      if (unmet.length === 0 || (res.body?.kind && res.body.kind !== 'decision')) continue;
      const g = { taskId: c.id, user: c.owner, unmetKeys: unmet.map((x) => x.key), detail: res.body };
      if ((res.body?.allowedActions ?? []).includes('approve')) return g;
      fallback ??= g;
    }
    return fallback;
  })());
}

/** Un task qualunque assegnato a un utente del tenant A, per le validazioni del corpo. */
async function anyOwnTask() {
  if (config.gateTaskId && config.gateUser) return { id: config.gateTaskId, owner: config.gateUser };
  const todo = (await tenantAData()).tasks.filter((t) => t.filter === 'todo');
  return todo.find((t) => t.raw?.kind === 'decision') ?? todo[0];
}

function stableTaskView(detail: any) {
  return JSON.stringify({ conditions: detail?.conditions, allowedActions: detail?.allowedActions, workflow: detail?.workflow });
}

describe('[contratto] gate lato server', () => {
  test('approve con condizioni non soddisfatte → 409 GATE_NOT_SATISFIED con details.unmet', async ({ skip }) => {
    const g = await gateTask();
    if (!g) skip('nessun task con condizioni non soddisfatte nel tenant A (impostare AGH_GATE_TASK_ID/AGH_GATE_USER)');
    const res = await api('POST', `/tasks/${g!.taskId}/decision`, {
      user: g!.user,
      json: { action: 'approve', rationale: 'Tentativo di approvazione con gate aperto' },
    });
    expect(res.status, d(res)).toBe(409);
    expect(errorCode(res)).toBe('GATE_NOT_SATISFIED');
    const unmet = res.body?.error?.details?.unmet;
    expect(Array.isArray(unmet), `details.unmet deve essere un elenco: ${d(res)}`).toBe(true);
    expect(unmet.length).toBeGreaterThan(0);
    const reported = JSON.stringify(unmet);
    for (const key of g!.unmetKeys) if (key) expect(reported, `condizione ${key} non riportata in unmet`).toContain(key);
  });

  test('dopo il 409 il task è invariato (nessuna transizione parziale)', async ({ skip }) => {
    const g = await gateTask();
    if (!g) skip('nessun task con condizioni non soddisfatte nel tenant A');
    const before = await api('GET', `/tasks/${g!.taskId}`, { user: g!.user });
    await api('POST', `/tasks/${g!.taskId}/decision`, {
      user: g!.user,
      json: { action: 'approve', rationale: 'Tentativo di approvazione con gate aperto' },
    });
    const after = await api('GET', `/tasks/${g!.taskId}`, { user: g!.user });
    expect(stableTaskView(after.body)).toBe(stableTaskView(before.body));
  });

  test('[SEC-17] condizioni dichiarate "soddisfatte" dal client non aprono il gate', async ({ skip }) => {
    const g = await gateTask();
    if (!g) skip('nessun task con condizioni non soddisfatte nel tenant A');
    const forged = (g!.detail.conditions as any[]).map((c) => ({ key: c.key, label: c.label, satisfied: true }));
    const res = await api('POST', `/tasks/${g!.taskId}/decision`, {
      user: g!.user,
      json: { action: 'approve', rationale: 'Tentativo con condizioni falsificate', conditions: forged },
    });
    // 400 se il campo non è ammesso per "approve"; mai un'approvazione riuscita.
    expect([400, 409], d(res)).toContain(res.status);
    if (res.status === 409) expect(errorCode(res)).toBe('GATE_NOT_SATISFIED');
  });

  test('[SEC-16] approve_with_conditions senza condizioni → 400 (non è una scorciatoia al gate)', async ({ skip }) => {
    const g = await gateTask();
    if (!g) skip('nessun task con condizioni non soddisfatte nel tenant A');
    const res = await api('POST', `/tasks/${g!.taskId}/decision`, {
      user: g!.user,
      json: { action: 'approve_with_conditions', rationale: 'Approvazione condizionata senza condizioni', conditions: [] },
    });
    expect([400, 409], d(res)).toContain(res.status);
  });
});

describe('[contratto] motivazione obbligatoria per ogni azione', () => {
  for (const action of ACTIONS) {
    test(`"${action}" senza rationale → 400`, async ({ skip }) => {
      const t = await anyOwnTask();
      if (!t) skip('nessun task "todo" nel tenant A');
      const res = await api('POST', `/tasks/${t!.id}/decision`, { user: t!.owner, json: { action } });
      expect(res.status, d(res)).toBe(400);
    });
  }

  const blanks: [string, unknown][] = [
    ['stringa vuota', ''],
    ['solo spazi', '     '],
    ['null', null],
    ['numero', 12345],
    ['oggetto', { text: 'motivazione' }],
  ];
  for (const [label, rationale] of blanks) {
    test(`[SEC-18] rationale ${label} → 400`, async ({ skip }) => {
      const t = await anyOwnTask();
      if (!t) skip('nessun task "todo" nel tenant A');
      const res = await api('POST', `/tasks/${t!.id}/decision`, {
        user: t!.owner,
        json: { action: 'request_integration', rationale },
      });
      expect(res.status, d(res)).toBe(400);
    });
  }

  test('azione non prevista dal contratto → 400', async ({ skip }) => {
    const t = await anyOwnTask();
    if (!t) skip('nessun task "todo" nel tenant A');
    const res = await api('POST', `/tasks/${t!.id}/decision`, {
      user: t!.owner,
      json: { action: 'force_approve', rationale: 'Azione inesistente' },
    });
    expect(res.status, d(res)).toBe(400);
  });

  test('revisione di evidenza senza rationale → 400', async ({ skip }) => {
    const reviewer = (await userWithRole('A', 'compliance')) ?? (await userWithRole('A', 'caio'));
    const ev = (await tenantAData()).evidence[0];
    if (!reviewer || !ev) skip('revisore o evidenza non disponibili nel tenant A');
    const res = await api('POST', `/evidence/${ev!.id}/review`, { user: reviewer, json: { outcome: 'approved' } });
    expect(res.status, d(res)).toBe(400);
  });

  test('revisione di evidenza con outcome non valido → 400', async ({ skip }) => {
    const reviewer = (await userWithRole('A', 'compliance')) ?? (await userWithRole('A', 'caio'));
    const ev = (await tenantAData()).evidence[0];
    if (!reviewer || !ev) skip('revisore o evidenza non disponibili nel tenant A');
    const res = await api('POST', `/evidence/${ev!.id}/review`, {
      user: reviewer,
      json: { outcome: 'auto_approved', rationale: 'Esito non previsto dal contratto' },
    });
    expect(res.status, d(res)).toBe(400);
  });
});
