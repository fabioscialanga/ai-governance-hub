/**
 * Contratto 0.3.0 — presidi di governo con seconda approvazione (SEC-62) e registro dell'organizzazione
 * (SEC-64). Ogni test ripristina lo stato. Richiede l'ambiente dedicato (AGH_ALLOW_DESTRUCTIVE=1).
 */
import { describe, expect, test } from 'vitest';
import { allTodo } from '../src/wizard.js';
import { api, asList, describe as d, errorCode } from '../src/http.js';
import { closeAnalisiGate, decideAsAssignee, moduleStates, needSeed, setModule, setModuleConfirmed, SYS, TASK, U } from '../src/v2.js';

// 0.4.0: anche board_reporting richiede la seconda approvazione (T-86)
const GOVERNANCE = ['change_management', 'incidents', 'shadow_ai', 'vendors', 'board_reporting'];

async function openTasks(user: string, category: string) {
  return (await allTodo(user)).filter((t) => t.category === category);
}

describe('[contratto 0.3.0] disattivare un presidio di governo richiede una seconda persona', () => {
  for (const key of GOVERNANCE) {
    test(`${key}: 202, il presidio resta attivo, l'attività va a una persona diversa da chi chiede, che non può confermare`, async ({ skip }) => {
      await needSeed(skip);
      if (!(await moduleStates(U.fserra))[key]) skip(`${key} non attivo nel seed`);
      const r = await setModule(U.fserra, key, false);
      try {
        expect(r.status, d(r)).toBe(202);
        expect(r.body?.active).toBe(true);
        expect(r.body?.requiresSecondApproval).toBe(true);
        const taskId = r.body?.pendingChange?.taskId;
        expect(taskId).toBeTruthy();
        expect((await moduleStates(U.fserra))[key], 'presidio spento prima della conferma').toBe(true);
        const task = await api('GET', `/tasks/${taskId}`, { user: U.fserra });
        expect(task.body?.assigneeId).toBeTruthy();
        expect(task.body?.assigneeId).not.toBe(U.fserra);
        const self = await api('POST', `/tasks/${taskId}/decision`, { user: U.fserra, json: { action: 'approve', rationale: 'Autoconferma della disattivazione' } });
        expect([403], d(self)).toContain(self.status);
      } finally {
        // ritiro: si chiede di nuovo lo stato corrente
        await setModule(U.fserra, key, true);
      }
      expect((await moduleStates(U.fserra))[key]).toBe(true);
      const after = await api('GET', '/modules', { user: U.fserra });
      expect(asList(after.body).find((m) => m.key === key)?.pendingChange ?? null).toBeNull();
    });
  }

  test('una seconda richiesta di disattivazione non lascia attività orfane (una sola attività aperta)', async ({ skip }) => {
    await needSeed(skip);
    const before = (await openTasks(U.laura, 'module_change')).length;
    const r1 = await setModule(U.fserra, 'vendors', false);
    const r2 = await setModule(U.fserra, 'vendors', false);
    try {
      expect([r1.status, r2.status], `${d(r1)} | ${d(r2)}`).toEqual([202, 202]);
      const after = (await openTasks(U.laura, 'module_change')).length;
      expect(after - before, 'due attività di conferma aperte per la stessa richiesta').toBe(1);
    } finally {
      await setModule(U.fserra, 'vendors', true);
      // pulizia delle eventuali attività orfane rimaste aperte
      for (const t of await openTasks(U.laura, 'module_change')) await decideAsAssignee(t.id, 'request_integration', 'Pulizia della suite');
    }
  });

  test('presidi non di governo (navigator, people): cambio immediato (200)', async ({ skip }) => {
    await needSeed(skip);
    for (const key of ['navigator', 'people']) {
      const before = (await moduleStates(U.fserra))[key];
      const r = await setModule(U.fserra, key, !before);
      expect(r.status, `${key}: ${d(r)}`).toBe(200);
      await setModule(U.fserra, key, before);
    }
  });

  test('a presidio change_management spento una modifica rilevante apre comunque una verifica (workflow del registro)', async ({ skip }) => {
    await needSeed(skip);
    const target = '30000000-0000-4000-8000-000000000003';
    const card = await api('GET', `/systems/${target}`, { user: U.marco });
    const model = card.body?.technology?.modelName ?? null;
    // una verifica di modifica rilevante già aperta a presidio attivo (caso frequente)
    const first = await api('PATCH', `/systems/${target}`, { user: U.marco, json: { modelName: `modello-on-${Date.now()}`, rationale: 'Cambio di modello a presidio attivo' } });
    expect(first.status, d(first)).toBe(200);
    await setModuleConfirmed(U.fserra, 'change_management', false);
    try {
      const res = await api('PATCH', `/systems/${target}`, { user: U.marco, json: { modelName: `modello-${Date.now()}`, rationale: 'Cambio di modello' } });
      expect(res.status, d(res)).toBe(200);
      expect(res.body?.change?.workflowId, d(res)).toBeTruthy();
      const wf = await api('GET', `/systems/${target}/workflow`, { user: U.marco });
      expect(wf.body, 'workflow della modifica non visibile a presidio spento').not.toBeNull();
    } finally {
      await setModuleConfirmed(U.fserra, 'change_management', true);
      await api('PATCH', `/systems/${target}`, { user: U.marco, json: { modelName: model, rationale: 'Ripristino della suite' } });
    }
  });

  test('[SEC-62] le verifiche già in corso del presidio spento restano visibili e decidibili (senza consumarle)', async ({ skip }) => {
    await needSeed(skip);
    await closeAnalisiGate(); // il tentativo di approvazione deve rispondere 409 e non chiudere l'attività condivisa
    await setModuleConfirmed(U.fserra, 'change_management', false);
    try {
      const wf = await api('GET', `/systems/${SYS.analisiDocumenti}/workflow`, { user: U.fserra });
      expect(wf.body, 'verifica in corso nascosta').not.toBeNull();
      const detail = await api('GET', `/tasks/${TASK.analisiApproval}`, { user: U.fserra });
      expect(detail.body?.allowedActions ?? [], 'verifica in corso non più decidibile').toContain('approve');
      const dec = await api('POST', `/tasks/${TASK.analisiApproval}/decision`, {
        user: U.fserra,
        json: { action: 'approve', rationale: 'Approvazione con presidio spento e gate chiuso' },
      });
      expect(dec.status, d(dec)).toBe(409);
      expect(errorCode(dec)).toBe('GATE_NOT_SATISFIED');
    } finally {
      await setModuleConfirmed(U.fserra, 'change_management', true);
    }
  });
});

describe('[contratto 0.3.0] registro dell\'organizzazione (GET /audit-trail)', () => {
  test('caio e auditor leggono; gli altri ruoli → 403', async ({ skip }) => {
    await needSeed(skip, false);
    for (const user of [U.fserra, U.elena]) expect((await api('GET', '/audit-trail', { user, query: { limit: 5 } })).status).toBe(200);
    for (const user of [U.laura, U.marco, U.roberto, U.davide]) {
      const r = await api('GET', '/audit-trail', { user, query: { limit: 5 } });
      expect(r.status, d(r)).toBe(403);
    }
  });

  test('contiene gli eventi senza impiego (presidi) e solo del proprio tenant', async ({ skip }) => {
    await needSeed(skip);
    await setModule(U.fserra, 'vendors', false); // richiesta (202) → evento di organizzazione
    await setModule(U.fserra, 'vendors', true); // ritiro
    const a = await api('GET', '/audit-trail', { user: U.elena, query: { limit: 50, scope: 'organization' } });
    expect(a.status, d(a)).toBe(200);
    const actions = asList(a.body).map((e) => e.action);
    expect(actions.some((x) => String(x).startsWith('module.')), actions.slice(0, 10).join(',')).toBe(true);
    const b = await api('GET', '/audit-trail', { user: U.anna, query: { limit: 100, scope: 'all' } });
    expect(b.text).not.toContain(U.fserra);
    expect(b.text).not.toContain('CANARY-ALFA');
  });

  test('parametri non validi → 400; nessun verbo di scrittura', async ({ skip }) => {
    await needSeed(skip, false);
    expect((await api('GET', '/audit-trail', { user: U.fserra, query: { limit: 1000 } })).status).toBe(400);
    expect((await api('GET', '/audit-trail', { user: U.fserra, query: { scope: 'tenants' } })).status).toBe(400);
    for (const m of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      const r = await api(m, '/audit-trail', { user: U.fserra, json: m === 'DELETE' ? undefined : { action: 'x' } });
      expect([404, 405], d(r)).toContain(r.status);
    }
  });
});
