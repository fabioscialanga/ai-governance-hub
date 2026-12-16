/** Decimo giro di sicurezza (T-112…T-115, T-107 lato MVP 3, celle omogenee). */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { activateRegister, addPerson, call, freshApp, MVP3_DB, RAT, roleId, S, T, U, withPg } from './helpers.js';
import { createDb, withTenant } from '../src/db/client.js';
import { takeSnapshot } from '../src/mvp3/common/indicators.js';
import { canSeeMvp3Task } from '../src/mvp3/task-visibility.js';
import { suppress, bandNumerators } from '../src/mvp3/common/threshold.js';
import type { Principal } from '../src/auth/types.js';

let app: FastifyInstance;
let ADMIN: string;
let OVERSIGHT: string;
let REVIEWER: string;
const SYSTEMS = [1, 2, 3, 4, 5].map((n) => `30000000-0000-4000-8000-${String(n).padStart(12, '0')}`);

beforeAll(async () => {
  app = await freshApp();
  await activateRegister(app);
  ADMIN = await roleId(app, 'Amministratore di sistema');
  OVERSIGHT = await roleId(app, 'Operatore di sorveglianza');
  REVIEWER = await roleId(app, 'Revisore delle decisioni');
});
afterAll(async () => {
  await app?.close();
});

const dec = (task: string, user: string, action = 'approve') => call(app, 'POST', `/tasks/${task}/decision`, user, { action, rationale: RAT });
const assessBody = (assessorUserId: string, extra: Record<string, unknown> = {}) => ({
  method: 'observed_on_job',
  assessedOn: '2026-11-25',
  passed: true,
  evidenceKind: 'internal_documented_test',
  documentReference: 'Verbale di osservazione n. 12',
  assessorUserId,
  ...extra,
});

describe('T-112: la soglia conta persone distinte', () => {
  it('unità: una persona in cinque righe non è un gruppo di cinque; la soppressione complementare conta le persone', () => {
    const one = suppress(5, [{ key: 'build', members: ['p1', 'p1', 'p1', 'p1', 'p1'], values: { numerator: 0 } }]);
    expect(one.total.suppressed).toBe(true);
    // due famiglie con persone in comune: le righe nascoste appartengono a 2 persone → si sopprime anche l'altra cella
    const r = suppress(5, [
      { key: 'use', members: ['a', 'b', 'c', 'd', 'e', 'f'], values: { numerator: 3 } },
      { key: 'build', members: ['a', 'g'], values: { numerator: 0 } },
    ]);
    expect(r.total.n).toBe(7);
    expect(r.cells.every((c) => c.suppressed)).toBe(true);
    // celle con persone condivise ma il residuo ha almeno k persone: la cella grande resta visibile
    const r2 = suppress(5, [
      { key: 'use', members: ['a', 'b', 'c', 'd', 'e', 'f'], values: { numerator: 3 } },
      { key: 'build', members: ['g', 'h'], values: { numerator: 0 } },
      { key: 'operate', members: ['i', 'j', 'k'], values: { numerator: 1 } },
    ]);
    expect(r2.cells.find((c) => c.key === 'use')!.suppressed).toBe(false);
    expect(r2.cells.filter((c) => c.suppressed).map((c) => c.key).sort()).toEqual(['build', 'operate']);
  });

  it('API: una sola persona con cinque ruoli critici: il board non vede la copertura', async () => {
    const first = await call(app, 'POST', '/people/person-roles', U.davide, { newPerson: { displayName: 'Unica Persona', employmentType: 'employee' }, roleProfileId: ADMIN, systemId: SYSTEMS[0], basis: 'activity', rationale: RAT });
    expect(first.status).toBe(201);
    for (const systemId of SYSTEMS.slice(1)) {
      const r = await call(app, 'POST', '/people/person-roles', U.davide, { personId: first.body.personId, roleProfileId: ADMIN, systemId, basis: 'activity', rationale: RAT });
      expect(r.status).toBe(201);
    }
    const board = await call(app, 'GET', '/people/overview', U.roberto);
    expect(board.body.criticalCoverage.suppressed).toBe(true);
    const caio = await call(app, 'GET', '/people/overview', U.fserra);
    expect(caio.body.criticalCoverage.suppressed).toBe(true);
    expect(caio.body.byFamily.every((f: any) => f.suppressed)).toBe(true);
    // indicatore versionato: la fotografia (5 righe, 1 persona) non mostra valori
    const { db, pool } = createDb(MVP3_DB);
    try {
      const snap = await withTenant(db, T.alfa, (tx) => takeSnapshot(tx, T.alfa, 'qualified_roles', '2026-11', '2026-11-30'));
      expect(snap.denominator).toBe(5);
      expect((snap.perimeter as any).persons).toBe(1);
    } finally {
      await pool.end();
    }
    const s = await call(app, 'GET', '/mvp3/indicators/qualified_roles/snapshots', U.roberto);
    expect(s.body.items[0]).toMatchObject({ suppressed: true });
    expect(s.body.items[0].denominator).toBeUndefined();
    expect(s.body.items[0].numerator).toBeUndefined();
  });

  it('celle omogenee: per chi non è HR un numeratore sotto k è una fascia (con complemento), HR vede il valore', async () => {
    for (let i = 0; i < 6; i++) await addPerson(app, `Revisore ${i}`, REVIEWER, { basis: 'decision' });
    const caio = await call(app, 'GET', '/people/overview', U.fserra);
    expect(caio.body.criticalCoverage).toMatchObject({ suppressed: false, numerator: null, numeratorBand: 'lt_k', persons: 7 });
    expect(JSON.stringify(caio.body)).not.toMatch(/"numerator":0/);
    const hr = await call(app, 'GET', '/people/overview', U.davide);
    expect(hr.body.criticalCoverage.numerator).toBe(0);
    // unità: una sola cella in fascia con il totale esatto → si nasconde anche un'altra cella
    const b = bandNumerators(5, { numerator: 9 }, [
      { key: 'a', numerator: 2 },
      { key: 'b', numerator: 7 },
    ]);
    expect(b.totalBanded).toBe(false);
    expect([...b.banded.entries()].sort()).toEqual([
      ['a', 'lt_k'],
      ['b', 'hidden'],
    ]);
  });
});


describe('T-107: visibilità delle attività di MVP 3 (funzione per il motore)', () => {
  it('API: GET /tasks/:id della concessione → 404 per board, procurement e chi ha verificato; visibile ad assegnatario, HR e interessato', async () => {
    // persona collegata a un utente (Sara) per provare la vista dell'interessato
    const pr = await call(app, 'POST', '/people/person-roles', U.davide, { newPerson: { displayName: 'Sara Vitale', employmentType: 'employee', userId: U.sara }, roleProfileId: REVIEWER, basis: 'decision', rationale: RAT });
    expect(pr.status).toBe(201);
    const a = await call(app, 'POST', `/people/person-roles/${pr.body.id}/assessments`, U.paolo, assessBody(U.paolo, { method: 'case_review' }));
    expect(a.status).toBe(201);
    const id = a.body.grantTaskId;
    for (const u of [U.roberto, U.chiara, U.paolo, U.laura]) expect((await call(app, 'GET', `/tasks/${id}`, u)).status, u).toBe(404);
    for (const u of [U.davide, U.sara]) expect((await call(app, 'GET', `/tasks/${id}`, u)).status, u).toBe(200);
  });

  it('concessione visibile ad assegnatario, richiedente, verificatore e HR; non a board e procurement', async () => {
    const { db, pool } = createDb(MVP3_DB);
    try {
      const [task] = (await withPg(true, (c) => c.query(`select id, tenant_id, category, assignee_id, requested_by, assessed_by from tasks where category = 'qualification_grant' limit 1`))).rows;
      const t = { id: task.id, tenantId: task.tenant_id, category: task.category, assigneeId: task.assignee_id, requestedBy: task.requested_by, assessedBy: task.assessed_by };
      const who = (userId: string, role: string, tenantId = T.alfa): Principal => ({ userId, role: role as any, tenantId, tenantName: 'x', name: 'x', authMethod: 'demo' });
      const see = (pr: Principal) => withTenant(db, pr.tenantId, (tx) => canSeeMvp3Task(tx, pr, t));
      expect(await see(who(U.roberto, 'board'))).toBe(false);
      expect(await see(who(U.chiara, 'procurement'))).toBe(false);
      // chi ha registrato o condotto la verifica non la vede, se non è l'assegnatario né HR
      expect(await see(who(U.paolo, 'security'))).toBe(t.assigneeId === U.paolo);
      expect(await see(who(U.davide, 'hr'))).toBe(true);
      expect(await see(who(t.assigneeId, 'caio'))).toBe(true);
      expect(await see(who(U.valeria, 'hr', T.beta))).toBe(false);
      expect(await withTenant(db, T.alfa, (tx) => canSeeMvp3Task(tx, who(U.roberto, 'board'), { ...t, category: 'incident_triage' }))).toBeNull();
    } finally {
      await pool.end();
    }
  });
});
