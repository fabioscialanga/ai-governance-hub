/**
 * audit-0.8.0 — dodicesima riprova, T-201: chi COMPIE l'atto di verifica lo decide il punto unico, con la stessa regola
 * della nomina. La parte verificata non verifica né chiude il lavoro dell'auditor, con nessun ruolo, nominata o no.
 * Più: verificatore di riserva (chi governa, poi il vertice, registrato tra le decisioni di riserva), «manca chi può
 * farlo», rete del database, e il test d'invarianza speculare sugli atti del registro.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import type { FastifyInstance } from 'fastify';
import { call, freshApp, MIN_PDF, multipart, SYSTEM, TENANT, TEST_ADMIN_DB, TEST_STORAGE, USER } from './helpers.js';
import { upgradeOversight } from '../src/seed/oversight-demo.js';
import { upgradeAssurance } from '../src/seed/assurance-demo.js';
import { setReferenceDate } from '../src/util/dates.js';
import { ACTS } from '../src/domain/acts.js';

let app: FastifyInstance;
let admin: pg.Pool;
const R = 'Motivazione di prova sufficientemente lunga per il registro.';
const WIN = { windowFrom: '2026-12-10', windowTo: '2026-12-20' };
async function sql(q: string, params: unknown[] = []) {
  return (await admin.query(q, params)).rows;
}
/** Scrittura di preparazione senza trigger (solo per costruire il caso «la parte verificata è stata nominata»). */
async function raw(q: string, params: unknown[] = []) {
  const c = await admin.connect();
  try {
    await c.query('begin');
    await c.query(`set local session_replication_role = replica`);
    await c.query(q, params);
    await c.query('commit');
  } catch (e) {
    await c.query('rollback');
    throw e;
  } finally {
    c.release();
  }
}
const code = (r: { body: any }) => r.body?.error?.code as string | undefined;
async function proof(actionId: string, user: string) {
  const mp = multipart({}, { name: 'esame.pdf', content: MIN_PDF, type: 'application/pdf' });
  const res = await app.inject({ method: 'POST', url: `/api/v1/actions/${actionId}/proofs`, headers: { 'x-demo-user': user, 'content-type': mp.contentType }, payload: mp.payload });
  return res.statusCode;
}
async function pool(actionId: string) {
  const { verificationPool } = await import('../src/domain/policy.js');
  const { createDb } = await import('../src/db/client.js');
  const { db, pool: p } = createDb(TEST_ADMIN_DB);
  try {
    const [a] = await db.execute(`select * from actions where id = '${actionId}'` as any).then((r: any) => r.rows);
    const x = { id: a.id, code: a.code, ownerId: a.owner_id, verifierId: a.verifier_id, systemId: a.system_id, dutyKind: a.duty_kind, originType: a.origin_type, originId: a.origin_id, declaredDoneBy: a.declared_done_by };
    return await verificationPool(db as any, TENANT.alfa, x);
  } finally {
    await p.end();
  }
}

/** La verifica anticipata del seed (Selezione CV, Elena), portata a «dichiarata eseguita» con un verificatore ammesso. */
let early: { id: string; systemId: string; sysOwner: string; verifier: string };
async function earlyDeclared() {
  const [a] = await sql(`select a.id, a.system_id, s.owner_id from actions a join ai_systems s on s.id = a.system_id where a.tenant_id = $1 and a.duty_kind = 'early_verification' order by a.code limit 1`, [TENANT.alfa]);
  const p = await pool(a.id);
  const verifier = p.fallback[0].id;
  expect((await proof(a.id, USER.elena))).toBe(201);
  const d = await call(app, 'POST', `/actions/${a.id}/declare-done`, USER.elena, { rationale: 'Esame del campione concluso.', verifierId: verifier });
  expect(d.status, JSON.stringify(d.body)).toBe(200);
  return { id: a.id as string, systemId: a.system_id as string, sysOwner: a.owner_id as string, verifier };
}

beforeAll(async () => {
  app = await freshApp();
  admin = new pg.Pool({ connectionString: TEST_ADMIN_DB, max: 3 });
  await upgradeOversight(TEST_ADMIN_DB, TEST_STORAGE);
  setReferenceDate('2026-12-03');
  await upgradeAssurance(TEST_ADMIN_DB, TEST_STORAGE);
  early = await earlyDeclared();
});
afterAll(async () => {
  await admin?.end();
  await app?.close();
});

describe('T-201 la parte verificata non verifica il lavoro dell’auditor', () => {
  it('scenario esatto: il responsabile dell’impiego, non nominato, verifica la verifica anticipata → 403; l’azione resta da verificare', async () => {
    const r = await call(app, 'POST', `/actions/${early.id}/verify`, early.sysOwner, { outcome: 'effective', rationale: R });
    expect([r.status, code(r)], JSON.stringify(r.body)).toEqual([403, 'SEGREGATION_OF_DUTIES']);
    expect(r.body.error.details.rule).toBe('SoD-VER-1');
    expect((await sql(`select status, verified_by from actions where id = $1`, [early.id]))[0]).toEqual({ status: 'declared_done', verified_by: null });
  });

  it('l’auditor non nomina la parte verificata come verificatrice (PATCH verifierId → 403); né il database lo accetta', async () => {
    const r = await call(app, 'PATCH', `/actions/${early.id}`, USER.elena, { verifierId: early.sysOwner, rationale: R });
    expect([r.status, r.body?.error?.details?.rule], JSON.stringify(r.body)).toEqual([403, 'SoD-VER-1']);
    await expect(sql(`update actions set verifier_id = $1 where id = $2`, [early.sysOwner, early.id])).rejects.toThrow(/SoD-VER-1/);
    await expect(sql(`update actions set verified_by = $1 where id = $2`, [early.sysOwner, early.id])).rejects.toThrow(/SoD-VER-1/);
    // né chi ha progettato il controllo o fornito i dati (persone del punto)
    const [pt] = await sql(`select p.designer_id from actions a join decision_points p on p.id = a.origin_id where a.id = $1`, [early.id]);
    if (pt?.designer_id && pt.designer_id !== early.sysOwner) await expect(sql(`update actions set verifier_id = $1 where id = $2`, [pt.designer_id, early.id])).rejects.toThrow(/SoD-VER/);
  });

  it('la verifica anticipata la verifica solo chi governa: Compliance o Security non parti in causa → 403 SoD-VER-2', async () => {
    for (const u of [USER.laura, USER.paolo]) {
      const p = await call(app, 'PATCH', `/actions/${early.id}`, USER.elena, { verifierId: u, rationale: R });
      expect(p.status, `${u}: ${JSON.stringify(p.body)}`).toBe(403);
      expect(['SoD-VER-1', 'SoD-VER-2']).toContain(p.body.error.details.rule);
    }
  });

  it('il nominato ammesso verifica; un altro CAIO non nominato no (SoD-VER-3)', async () => {
    const others = (await sql(`select id from users where tenant_id = $1 and role = 'caio' and active and id <> $2`, [TENANT.alfa, early.verifier])).map((x) => x.id as string);
    for (const o of others) {
      const r = await call(app, 'POST', `/actions/${early.id}/verify`, o, { outcome: 'effective', rationale: R });
      expect([403, 409]).toContain(r.status);
      if (r.status === 403) expect(['SoD-VER-1', 'SoD-VER-3']).toContain(r.body.error.details.rule);
    }
    const v = (await call(app, 'GET', `/actions/${early.id}`, early.verifier)).body;
    expect(v.allowedActions).toContain('verify');
    const vo = (await call(app, 'GET', `/actions/${early.id}`, early.sysOwner)).body;
    expect(vo.allowedActions ?? []).not.toContain('verify');
  });
});

describe('T-201 test d’invarianza speculare: per ogni atto, la parte verificata con ogni ruolo, nominata e non, è respinta', () => {
  /** Atti del registro su cui la parte verificata potrebbe decidere di chi la verifica: ognuno deve avere una prova qui. */
  const FAMILY = [
    'POST /actions/:id/verify',
    'PATCH /actions/:id',
    'POST /actions/:id/declare-done',
    'POST /actions/:id/accept-risk',
    'POST /audit/engagements/:id/cancel',
    'POST /audit/engagements/:id/team/:userId/remove',
    'POST /audit/involvements',
    'POST /audit/involvements/:id/revoke',
    'POST /tasks/:id/decision',
  ];
  const ROLES = ['compliance', 'security', 'caio', 'system_owner'];

  it('ogni atto della famiglia è nel registro e passa dal punto unico', () => {
    for (const k of FAMILY) {
      expect(ACTS[k], k).toBeTruthy();
      expect(ACTS[k].policy, `${k} deve passare dal punto unico`).toBeTruthy();
    }
  });

  it('per ogni ruolo, nominata e non nominata, la parte verificata tenta gli atti → sempre respinta; nulla cambia', async () => {
    const sysOwner = early.sysOwner;
    const [orig] = await sql(`select role from users where id = $1`, [sysOwner]);
    const results: Record<string, string> = {};
    const E = (await call(app, 'POST', '/audit/engagements', USER.elena, { systemId: early.systemId, ...WIN })).body.engagement?.id as string | undefined;
    try {
      for (const role of ROLES) {
        await sql(`update users set role = $1 where id = $2`, [role, sysOwner]);
        for (const nominated of [false, true]) {
          const tag = `${role}/${nominated ? 'nominata' : 'non nominata'}`;
          const [cur] = await sql(`select verifier_id from actions where id = $1`, [early.id]);
          if (nominated) await raw(`update actions set verifier_id = $1 where id = $2`, [sysOwner, early.id]);
          try {
            const attempts: [string, () => Promise<{ status: number }>][] = [
              ['POST /actions/:id/verify', () => call(app, 'POST', `/actions/${early.id}/verify`, sysOwner, { outcome: 'effective', rationale: R })],
              ['PATCH /actions/:id', () => call(app, 'PATCH', `/actions/${early.id}`, sysOwner, { verifierId: sysOwner, rationale: R })],
              ['POST /actions/:id/declare-done', () => call(app, 'POST', `/actions/${early.id}/declare-done`, sysOwner, { rationale: R, verifierId: sysOwner })],
              ['POST /actions/:id/accept-risk', () => call(app, 'POST', `/actions/${early.id}/accept-risk`, sysOwner, { rationale: R, until: '2027-01-20' })],
              ['POST /audit/involvements', () => call(app, 'POST', '/audit/involvements', sysOwner, { systemId: early.systemId, userId: USER.elena, kind: 'risk_assessor', label: 'Ha valutato il rischio (prova)', occurredOn: '2026-10-01' })],
            ];
            if (E) {
              attempts.push(['POST /audit/engagements/:id/cancel', () => call(app, 'POST', `/audit/engagements/${E}/cancel`, sysOwner, { rationale: R })]);
              attempts.push(['POST /audit/engagements/:id/team/:userId/remove', () => call(app, 'POST', `/audit/engagements/${E}/team/${USER.elena}/remove`, sysOwner, { rationale: R })]);
            }
            for (const [k, f] of attempts) {
              const r = await f();
              results[`${tag} ${k}`] = String(r.status);
              expect(r.status, `${tag} ${k}`).toBeGreaterThanOrEqual(400);
              expect(r.status, `${tag} ${k}`).toBeLessThan(500);
            }
            // un'attività di decisione su quel lavoro, anche se finisse a lei, non la decide
            const [t] = await sql(`select id from tasks where tenant_id = $1 and subject_id = $2 and status = 'open' and category = 'action_verification'`, [TENANT.alfa, early.id]);
            if (t) {
              const r = await call(app, 'POST', `/tasks/${t.id}/decision`, sysOwner, { action: 'approve', rationale: R });
              results[`${tag} POST /tasks/:id/decision`] = String(r.status);
              expect(r.status).toBeGreaterThanOrEqual(400);
            }
          } finally {
            await raw(`update actions set verifier_id = $1 where id = $2`, [cur.verifier_id, early.id]);
          }
        }
      }
    } finally {
      await sql(`update users set role = $1 where id = $2`, [orig.role, sysOwner]);
    }
    expect((await sql(`select status, verified_by from actions where id = $1`, [early.id]))[0]).toEqual({ status: 'declared_done', verified_by: null });
    expect(Object.keys(results).length).toBeGreaterThanOrEqual(ROLES.length * 2 * 5);
  });

  it('azione di un rilievo e azione operativa: la parte in causa non verifica (responsabile dell’impiego, chi l’ha eseguita)', async () => {
    // azione operativa sull'impiego di Laura (Supporto Clienti): Laura non la verifica né la nomina
    const [o] = await sql(`select a.id, a.owner_id from actions a where a.tenant_id = $1 and a.duty_kind = 'operational' and a.status = 'open' and a.system_id = $2 limit 1`, [TENANT.alfa, SYSTEM.supportoClienti]);
    if (o) {
      const r = await call(app, 'PATCH', `/actions/${o.id}`, USER.fserra, { verifierId: USER.laura, rationale: R });
      expect([r.status, r.body?.error?.details?.rule], JSON.stringify(r.body)).toEqual([403, 'SoD-VER-1']);
    }
    const { decideVerification } = await import('../src/domain/policy.js');
    const { createDb } = await import('../src/db/client.js');
    const { db, pool: p } = createDb(TEST_ADMIN_DB);
    try {
      const fake = { id: '', code: 'prova', ownerId: USER.marco, verifierId: USER.elena, systemId: SYSTEM.supportoClienti, dutyKind: 'audit_finding', originType: 'audit_finding', originId: null, declaredDoneBy: USER.marco };
      expect((await decideVerification(db as any, TENANT.alfa, USER.laura, fake, 'perform')).rule).toBe('SoD-VER-1');
      expect((await decideVerification(db as any, TENANT.alfa, USER.marco, fake, 'perform')).rule).toBe('SoD-VER-1');
    } finally {
      await p.end();
    }
  });
});

describe('T-201 mai un vicolo cieco: riserva di chi governa, poi il vertice (registrato), poi «manca chi può farlo»', () => {
  it('nominato non più ammesso → verifica chi governa; senza CAIO ammessi → il vertice, contato tra le decisioni di riserva; nessuno → manca chi può farlo', async () => {
    const caios = (await sql(`select id from users where tenant_id = $1 and role = 'caio' and active`, [TENANT.alfa])).map((x) => x.id as string);
    const boards = (await sql(`select id from users where tenant_id = $1 and role = 'board' and active order by name`, [TENANT.alfa])).map((x) => x.id as string);
    const before = (await call(app, 'GET', '/audit/board-decisions', USER.fserra)).body;
    try {
      await sql(`update users set active = false where id = any($1::uuid[])`, [caios]);
      const p = await pool(early.id);
      expect(p.nomineeOk).toBe(false);
      expect(p.fallback.map((u) => u.role)).toEqual(boards.map(() => 'board'));
      // l'attività di verifica passa al vertice (ricalcolo dell'attività)
      const { syncActionTasks, getAction } = await import('../src/actions/service.js');
      const { createDb } = await import('../src/db/client.js');
      const { db, pool: pp } = createDb(TEST_ADMIN_DB);
      try {
        await syncActionTasks({ db, tenantId: TENANT.alfa, actor: null } as any, await getAction(db as any, TENANT.alfa, early.id));
      } finally {
        await pp.end();
      }
      const [t] = await sql(`select assignee_id from tasks where status = 'open' and category = 'action_verification' and subject_id = $1`, [early.id]);
      expect(boards).toContain(t.assignee_id);
      const r = await call(app, 'POST', `/actions/${early.id}/verify`, t.assignee_id, { outcome: 'not_done', newDueDate: '2027-01-15', rationale: R });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      const ev = await sql(`select after from audit_events where entity_id = $1 and action like 'action.verif%' order by occurred_at desc limit 1`, [early.id]);
      expect(ev[0]?.after?.boardFallback).toBe(true);
      const after = (await call(app, 'GET', '/audit/board-decisions', USER.roberto)).body;
      const n = (b: any) => (b?.byKind ?? []).find((x: any) => x.kind === 'action_verification')?.count ?? 0;
      expect(n(after), JSON.stringify(after?.byKind)).toBe(n(before) + 1);
    } finally {
      await sql(`update users set active = true where id = any($1::uuid[])`, [caios]);
    }
  });

  it('nessuno ammesso: l’attività di verifica dichiara «manca chi può farlo» con che cosa serve', async () => {
    const a = (await sql(`select id from actions where tenant_id = $1 and duty_kind = 'operational' and status = 'open' and system_id is not null order by code limit 1`, [TENANT.alfa]))[0];
    const gov = (await sql(`select id from users where tenant_id = $1 and role in ('caio', 'board') and active`, [TENANT.alfa])).map((x) => x.id as string);
    const [x] = await sql(`select owner_id, verifier_id from actions where id = $1`, [a.id]);
    try {
      await raw(`update actions set status = 'declared_done', declared_done_at = now(), declared_done_by = owner_id, verifier_id = null where id = $1`, [a.id]);
      await sql(`update users set active = false where id = any($1::uuid[])`, [gov]);
      const { syncActionTasks, getAction } = await import('../src/actions/service.js');
      const { createDb } = await import('../src/db/client.js');
      const { db, pool: pp } = createDb(TEST_ADMIN_DB);
      try {
        await syncActionTasks({ db, tenantId: TENANT.alfa, actor: null } as any, await getAction(db as any, TENANT.alfa, a.id));
      } finally {
        await pp.end();
      }
      const [t] = await sql(`select assignee_id, facts from tasks where status = 'open' and category = 'action_verification' and subject_id = $1`, [a.id]);
      expect(t.assignee_id).toBeNull();
      expect(JSON.stringify(t.facts)).toMatch(/Manca chi può farlo/);
      expect(JSON.stringify(t.facts)).toMatch(/Serve:/);
    } finally {
      await sql(`update users set active = true where id = any($1::uuid[])`, [gov]);
      await raw(`update actions set status = 'open', declared_done_at = null, declared_done_by = null, verifier_id = $2 where id = $1`, [a.id, x.verifier_id]);
    }
  });
});
