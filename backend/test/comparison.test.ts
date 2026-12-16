/**
 * «Confronto» (contratto conf-0.1.0, migrazione 0049): casi buoni e prove d'attacco (§12).
 * - vista: totali uguali all'indicatore di governance, ordine fisso, nessuna persona nella risposta;
 * - gruppi: un solo criterio (SoD-CON-2), soglia 3 impieghi e 2 responsabili, «Altri», niente valori per differenza
 *   (SoD-CON-3), anche con richieste ripetute su criteri diversi;
 * - riferimenti: alzare vale subito; abbassare o ritirare → decide un'altra persona (SoD-CON-1, anche con le origini);
 * - database: fotografie solo dalla funzione del giro, riferimenti non riscrivibili a mano;
 * - ruoli e organizzazioni: 403 agli altri ruoli, 404 sugli oggetti di un'altra organizzazione.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { call, freshApp, TENANT, TEST_ADMIN_DB, TEST_DB, USER } from './helpers.js';
import { computeComponents } from '../src/domain/governance.js';
import { activeModules } from '../src/domain/modules.js';
import { comparisonWorld, runComparisonSnapshots } from '../src/domain/comparison.js';

let app: FastifyInstance;
let admin: pg.Pool;
const R = 'Motivazione di prova sufficientemente lunga.';
const j = (r: { body: unknown }) => JSON.stringify(r.body);
const sql = async (q: string, p: unknown[] = []) => (await admin.query(q, p)).rows;
const GROUPS = ['category', 'risk_level', 'lifecycle', 'sourcing', 'area'];
const INDICATORS = ['inventory', 'risk_approved', 'requirements_covered', 'human_oversight', 'fully_documented'];
const areaKey = (name: string) => `a-${createHash('sha256').update(name.normalize('NFKC').trim().toLowerCase(), 'utf8').digest('hex').slice(0, 12)}`;

async function withDb<T>(url: string, tenantId: string, fn: (tx: any) => Promise<T>): Promise<T> {
  const { createDb, withTenant } = await import('../src/db/client.js');
  const { db, pool } = createDb(url);
  try {
    return await withTenant(db, tenantId, fn);
  } finally {
    await pool.end();
  }
}
async function activate(tenantId: string) {
  await sql(`insert into tenant_modules (tenant_id, module, active, changed_at) values ($1, 'benchmark', true, now()) on conflict (tenant_id, module) do update set active = true`, [tenantId]);
}
const setRef = (user: string, body: Record<string, unknown>) => call(app, 'POST', '/comparison/references', user, { kind: 'internal_target', sourceText: 'Piano di governo 2026', rationale: R, ...body });

beforeAll(async () => {
  app = await freshApp();
  admin = new pg.Pool({ connectionString: TEST_ADMIN_DB, max: 3 });
});
afterAll(async () => {
  await admin?.end();
  await app?.close();
});

describe('presidio e ruoli', () => {
  it('presidio spento → 409 MODULE_INACTIVE; dichiarato in /modules con la funzione internal_comparison', async () => {
    const r = await call(app, 'GET', '/comparison', USER.fserra);
    expect([r.status, r.body.error?.code, r.body.error?.details?.module]).toEqual([409, 'MODULE_INACTIVE', 'benchmark']);
    const m = await call(app, 'GET', '/modules', USER.fserra);
    const items = Array.isArray(m.body) ? m.body : (m.body.items ?? m.body.modules ?? []);
    const b = items.find((x: any) => x.key === 'benchmark');
    expect(b, j(m)).toMatchObject({ label: 'Confronto', active: false, features: ['internal_comparison'] });
    await activate(TENANT.alfa);
    await activate(TENANT.beta);
  });

  it('owner, HR, procurement, security: 403 su tutte le rotte; i quattro ruoli che leggono: 200', async () => {
    for (const u of [USER.marco, USER.davide, USER.chiara, USER.paolo]) {
      expect((await call(app, 'GET', '/comparison', u)).status).toBe(403);
      expect((await call(app, 'GET', '/comparison/groups/risk_level/high', u)).status).toBe(403);
      expect((await setRef(u, { indicatorKey: 'inventory', value: 90 })).status).toBe(403);
    }
    for (const u of [USER.fserra, USER.laura, USER.elena, USER.roberto]) {
      const r = await call(app, 'GET', '/comparison', u);
      expect(r.status, j(r)).toBe(200);
    }
    // auditor e vertice leggono ma non impostano
    expect((await setRef(USER.elena, { indicatorKey: 'inventory', value: 90 })).status).toBe(403);
    expect((await setRef(USER.roberto, { indicatorKey: 'inventory', value: 90 })).status).toBe(403);
  });
});

describe('vista', () => {
  it('i totali sono quelli dell’indicatore di governance; ordine fisso; frase di confine; nessuna persona', async () => {
    const r = await call(app, 'GET', '/comparison?groupBy=risk_level', USER.fserra);
    expect(r.status, j(r)).toBe(200);
    expect(r.body.indicators.map((i: any) => i.key)).toEqual(INDICATORS);
    expect(r.body.boundary).toContain('nessun dato esce');
    const comp = await withDb(TEST_ADMIN_DB, TENANT.alfa, async (tx) => (await computeComponents(tx, TENANT.alfa, await activeModules(tx, TENANT.alfa))).components);
    for (const k of ['inventory', 'risk_approved', 'requirements_covered', 'human_oversight']) {
      const c = comp.find((x: any) => x.key === k)!;
      const i = r.body.indicators.find((x: any) => x.key === k);
      expect([i.current.numerator, i.current.denominator], k).toEqual([c.numerator, c.denominator]);
    }
    expect(r.body.indicators[0].sentence).toMatch(/%/);
    expect(r.body.status.headline).toBeTruthy();
    // nessun identificativo né nome di persona (i responsabili non compaiono mai)
    const users = await sql(`select id::text, name from users where tenant_id = $1`, [TENANT.alfa]);
    const text = JSON.stringify(r.body);
    for (const u of users) {
      expect(text.includes(u.id), `id di ${u.name}`).toBe(false);
      expect(text.includes(u.name), `nome di ${u.name}`).toBe(false);
    }
    expect(text.toLowerCase()).not.toContain('benchmark');
  });

  it('i gruppi sommati per impiego danno i totali (stesse funzioni di lettura)', async () => {
    const w = await withDb(TEST_ADMIN_DB, TENANT.alfa, (tx) => comparisonWorld(tx, TENANT.alfa));
    for (const k of ['inventory', 'risk_approved', 'requirements_covered', 'human_oversight'] as const) {
      const num = w.systems.reduce((a, s) => a + (s.ind[k]?.num ?? 0), 0);
      expect(num, k).toBe(w.totals[k].num);
      if (k !== 'inventory') expect(w.systems.reduce((a, s) => a + (s.ind[k]?.den ?? 0), 0), k).toBe(w.totals[k].den);
    }
  });

  it('una sola fotografia o nessuna: «Serve almeno un altro trimestre» (Beta)', async () => {
    const r = await call(app, 'GET', '/comparison', USER.anna);
    expect(r.status, j(r)).toBe(200);
    expect(r.body.status.headline).toContain('Serve almeno un altro trimestre');
  });

  it('SoD-CON-4: un trimestre con regole diverse è «non confrontabile», senza valore', async () => {
    await withDb(TEST_DB, TENANT.alfa, async (tx) => {
      const { sql: s } = await import('drizzle-orm');
      await tx.execute(s`select agh_comparison_snapshot_write('2026-Q2', 'requirements_covered', 'score-1.1.0', 70, 100, '{}'::jsonb, 'governance_snapshot')`);
      const w = await comparisonWorld(tx, TENANT.alfa);
      await tx.execute(s`select agh_comparison_snapshot_write('2026-Q3', 'requirements_covered', ${w.rules.requirements_covered}, 76, 100, '{}'::jsonb, 'governance_snapshot')`);
    });
    const r = await call(app, 'GET', '/comparison', USER.laura);
    const i = r.body.indicators.find((x: any) => x.key === 'requirements_covered');
    expect(i.previous[0]).toMatchObject({ period: '2026-Q3', value: 76, comparable: true });
    expect(i.previous[1]).toMatchObject({ period: '2026-Q2', value: null, comparable: false });
    expect(i.previous[1].reason).toContain('score-1.1.0');
    expect(i.sentence).toContain('era 76% tre mesi fa');
  });
});

describe('gruppi (SoD-CON-2, SoD-CON-3)', () => {
  it('raggruppamenti non ammessi e ordinamenti → 400', async () => {
    for (const q of ['groupBy=owner', 'groupBy=user', 'groupBy=person', 'groupBy=area,risk_level', 'groupBy=area&groupBy=risk_level', 'groupBy=__proto__', '__proto__=x', 'groupBy=constructor']) {
      const r = await call(app, 'GET', `/comparison?${q}`, USER.fserra);
      expect([q, r.status, r.body.error?.code]).toEqual([q, 400, 'GROUPING_NOT_ALLOWED']);
    }
    for (const q of ['sort=value', 'order=desc', 'orderBy=value']) {
      const r = await call(app, 'GET', `/comparison?${q}`, USER.fserra);
      expect([q, r.status]).toEqual([q, 400]);
    }
    expect((await call(app, 'GET', '/comparison?periods=99', USER.fserra)).status).toBe(400);
    expect((await call(app, 'GET', '/comparison?altro=1', USER.fserra)).status).toBe(400);
    expect((await call(app, 'GET', '/comparison/groups/owner/x', USER.fserra)).status).toBe(400);
  });

  it('ogni gruppo mostrato ha almeno 3 impieghi e 2 responsabili; i gruppi coprono tutti gli impieghi; nessun valore ricavabile per differenza', async () => {
    const [{ n }] = await sql(`select count(*)::int as n from ai_systems where tenant_id = $1 and lifecycle_status <> 'retired'`, [TENANT.alfa]);
    for (const g of GROUPS) {
      const r = await call(app, 'GET', `/comparison?groupBy=${g}`, USER.fserra);
      expect(r.status, j(r)).toBe(200);
      const items = r.body.groups.items as any[];
      if (!items.length) {
        expect(r.body.groups.note).toContain('Troppo pochi');
        continue;
      }
      expect(items.reduce((a, i) => a + i.systems, 0), g).toBe(n);
      for (const it of items) {
        expect(it.systems, `${g}/${it.key}`).toBeGreaterThanOrEqual(3);
        const d = await call(app, 'GET', `/comparison/groups/${g}/${it.key}`, USER.fserra);
        expect(d.status, j(d)).toBe(200);
        const ids = d.body.items.map((x: any) => x.systemId);
        expect(ids.length).toBe(it.systems);
        const [{ o }] = await sql(`select count(distinct owner_id)::int as o from ai_systems where id = any($1::uuid[])`, [ids]);
        expect(o, `${g}/${it.key}: responsabili distinti`).toBeGreaterThanOrEqual(2);
        expect(JSON.stringify(d.body)).not.toMatch(/owner/i);
      }
      // per ogni indicatore: nessun valore nascosto in un solo gruppo (altrimenti il totale meno gli altri lo rivela)
      for (const k of INDICATORS) {
        const hidden = items.filter((i) => (i.hiddenValues ?? []).includes(k)).length;
        expect(hidden === 0 || hidden >= 2, `${g}/${k}: ${hidden} nascosti`).toBe(true);
      }
    }
  });

  it('un’area con 3 impieghi di un solo responsabile non si vede da sola (né il suo elenco: 404)', async () => {
    const own = await sql(`select owner_id, array_agg(id order by code) as ids from ai_systems where tenant_id = $1 and lifecycle_status <> 'retired' group by owner_id having count(*) >= 3 order by count(*) desc limit 1`, [TENANT.alfa]);
    expect(own.length, 'serve un responsabile con almeno 3 impieghi nel seed').toBe(1);
    const ids = own[0].ids.slice(0, 3);
    await sql(`update ai_systems set business_owner = 'Area Prova Solitaria' where id = any($1::uuid[])`, [ids]);
    const r = await call(app, 'GET', '/comparison?groupBy=area', USER.fserra);
    expect(r.status, j(r)).toBe(200);
    expect(r.body.groups.items.some((i: any) => i.label === 'Area Prova Solitaria')).toBe(false);
    const d = await call(app, 'GET', `/comparison/groups/area/${areaKey('Area Prova Solitaria')}`, USER.fserra);
    expect(d.status).toBe(404);
    // ripetendo con criteri diversi: mai un valore per impiego, mai un gruppo sotto soglia
    for (const g of GROUPS) {
      const x = await call(app, 'GET', `/comparison?groupBy=${g}`, USER.laura);
      for (const it of x.body.groups.items) {
        expect(it.systems).toBeGreaterThanOrEqual(3);
        const det = await call(app, 'GET', `/comparison/groups/${g}/${it.key}`, USER.laura);
        for (const s of det.body.items) expect(Object.keys(s).sort()).toEqual(['code', 'lifecycle', 'lifecycleLabel', 'systemId', 'systemName', 'systemShortName']);
      }
    }
  });

  it('Beta (pochi impieghi, un responsabile): nessun gruppo, nessun numero', async () => {
    const r = await call(app, 'GET', '/comparison?groupBy=risk_level', USER.anna);
    expect(r.status, j(r)).toBe(200);
    expect(r.body.groups.items).toEqual([]);
    expect(r.body.groups.note).toContain('Troppo pochi');
  });

  it('un altro tenant: i gruppi di Alfa non esistono per Beta (404)', async () => {
    const a = await call(app, 'GET', '/comparison?groupBy=lifecycle', USER.fserra);
    const it = a.body.groups.items[0];
    expect(it).toBeTruthy();
    expect((await call(app, 'GET', `/comparison/groups/lifecycle/${it.key}`, USER.anna)).status).toBe(404);
  });
});

describe('riferimenti (SoD-CON-1)', () => {
  it('campi del server e campi non previsti → 400; fonte obbligatoria per un valore esterno', async () => {
    for (const f of ['status', 'lowers', 'proposedBy', 'decidedBy', 'taskId', 'baseValue']) {
      const r = await setRef(USER.fserra, { indicatorKey: 'inventory', value: 90, [f]: f === 'lowers' ? false : USER.laura });
      expect([f, r.status, r.body.error?.details?.serverOwned]).toEqual([f, 400, true]);
    }
    expect((await setRef(USER.fserra, { indicatorKey: 'owner_score', value: 90 })).status).toBe(400);
    expect((await setRef(USER.fserra, { indicatorKey: 'inventory', value: 101 })).status).toBe(400);
    expect((await setRef(USER.fserra, { indicatorKey: 'inventory', value: 90, extra: 1 })).body.error?.details?.field).toBe('extra');
    const e = await call(app, 'POST', '/comparison/references', USER.fserra, { indicatorKey: 'inventory', kind: 'external_cited', value: 70, rationale: R });
    expect([e.status, e.body.error?.details?.field]).toEqual([400, 'sourceText']);
  });

  it('primo riferimento e valore più severo: in vigore subito (201)', async () => {
    const a = await setRef(USER.fserra, { indicatorKey: 'requirements_covered', value: 85 });
    expect([a.status, a.body.status], j(a)).toEqual([201, 'active']);
    const b = await setRef(USER.laura, { indicatorKey: 'requirements_covered', value: 88 });
    expect([b.status, b.body.status]).toEqual([201, 'active']);
    const rows = await sql(`select status, value::float from comparison_references where tenant_id = $1 and indicator_key = 'requirements_covered' order by created_at`, [TENANT.alfa]);
    expect(rows).toEqual([{ status: 'superseded', value: 85 }, { status: 'active', value: 88 }]);
    const v = await call(app, 'GET', '/comparison', USER.laura);
    const i = v.body.indicators.find((x: any) => x.key === 'requirements_covered');
    expect(i.reference).toMatchObject({ kind: 'internal_target', value: 88, pending: null });
    expect(i.sentence).toContain('il vostro obiettivo interno è 88%');
  });

  it('abbassare → 202, decide il vertice (enterprise); vale il riferimento attuale; chi propone non approva (403 SoD-CON-1)', async () => {
    const p = await setRef(USER.laura, { indicatorKey: 'requirements_covered', value: 75 });
    expect([p.status, p.body.status], j(p)).toEqual([202, 'awaiting_decision']);
    expect(p.body.deciderName).toBe('Roberto Lombardi');
    expect(p.body.whatHappensNext).toContain('Fino ad allora vale il riferimento attuale (88%)');
    const [t] = await sql(`select assignee_id, category, decider_roles from tasks where id = $1`, [p.body.taskId]);
    expect(t).toMatchObject({ assignee_id: USER.roberto, category: 'comparison_reference_lowering', decider_roles: ['board'] });
    const v = await call(app, 'GET', '/comparison', USER.fserra);
    const i = v.body.indicators.find((x: any) => x.key === 'requirements_covered');
    expect(i.reference.value).toBe(88);
    expect(i.reference.pending.sentence).toContain('È stato proposto di abbassarlo a 75%: decide Roberto Lombardi');
    // un secondo abbassamento mentre il primo è in attesa → 409
    const again = await setRef(USER.fserra, { indicatorKey: 'requirements_covered', value: 70 });
    expect([again.status, again.body.error?.code]).toEqual([409, 'REFERENCE_PENDING']);
    // chi propone non decide (anche se fosse il destinatario): rotta del confronto e rotta delle attività
    await sql(`update tasks set assignee_id = $2 where id = $1`, [p.body.taskId, USER.laura]);
    const self = await call(app, 'POST', `/comparison/references/${p.body.id}/decision`, USER.laura, { decision: 'approve', rationale: R });
    expect([self.status, self.body.error?.details?.rule]).toEqual([403, 'SoD-CON-1']);
    const viaTask = await call(app, 'POST', `/tasks/${p.body.taskId}/decision`, USER.laura, { action: 'approve', rationale: R });
    expect(viaTask.status).toBe(403);
    await sql(`update tasks set assignee_id = $2 where id = $1`, [p.body.taskId, USER.roberto]);
    const [ev] = await sql(`select count(*)::int as n from audit_events where tenant_id = $1 and action = 'comparison.segregation_refused'`, [TENANT.alfa]);
    expect(ev.n).toBeGreaterThanOrEqual(1);
    // chi non è il destinatario → 403 FORBIDDEN
    const other = await call(app, 'POST', `/comparison/references/${p.body.id}/decision`, USER.fserra, { decision: 'approve', rationale: R });
    expect([other.status, other.body.error?.code]).toEqual([403, 'FORBIDDEN']);
    expect((await sql(`select status from comparison_references where id = $1`, [p.body.id]))[0].status).toBe('awaiting_decision');
  });

  it('un’origine di chi propone non approva (403 SoD-CON-1); il vertice non coinvolto approva e il nuovo valore vale', async () => {
    const [pend] = await sql(`select id, task_id from comparison_references where tenant_id = $1 and status = 'awaiting_decision' and indicator_key = 'requirements_covered'`, [TENANT.alfa]);
    // un membro del vertice creato da chi propone (Laura è la sua origine), destinatario dell'attività
    const [ott] = await sql(`insert into users (tenant_id, name, email, role) values ($1, 'Ottavia Prova', 'ottavia.prova@alfa.example', 'board'::user_role) returning id`, [TENANT.alfa]);
    await sql(`insert into account_origins (tenant_id, user_id, origin_user_id, kind, created_at) values ($1, $2, $3, 'create', '2026-11-01T10:00:00Z')`, [TENANT.alfa, ott.id, USER.laura]);
    await sql(`update tasks set assignee_id = $2 where id = $1`, [pend.task_id, ott.id]);
    try {
      const o = await call(app, 'POST', `/comparison/references/${pend.id}/decision`, ott.id, { decision: 'approve', rationale: R });
      expect([o.status, o.body.error?.details?.rule], j(o)).toEqual([403, 'SoD-CON-1']);
    } finally {
      await sql(`update tasks set assignee_id = $2 where id = $1`, [pend.task_id, USER.roberto]);
      await sql(`update users set active = false where id = $1`, [ott.id]);
    }
    const ok = await call(app, 'POST', `/comparison/references/${pend.id}/decision`, USER.roberto, { decision: 'approve', rationale: R });
    expect([ok.status, ok.body.status], j(ok)).toEqual([200, 'active']);
    const rows = await sql(`select status, value::float, decided_by from comparison_references where tenant_id = $1 and indicator_key = 'requirements_covered' and status in ('active','superseded') order by created_at desc limit 2`, [TENANT.alfa]);
    expect(rows[0]).toMatchObject({ status: 'active', value: 75, decided_by: USER.roberto });
    const closed = await call(app, 'POST', `/comparison/references/${pend.id}/decision`, USER.roberto, { decision: 'reject', rationale: R });
    expect([closed.status, closed.body.error?.code]).toEqual([409, 'DECISION_CLOSED']);
    const [ev] = await sql(`select count(*)::int as n from audit_events where tenant_id = $1 and action = 'comparison.reference_lowering_decided'`, [TENANT.alfa]);
    expect(ev.n).toBe(1);
  });

  it('ritirare è un abbassamento (202); respinto, resta il riferimento attuale', async () => {
    const [act] = await sql(`select id from comparison_references where tenant_id = $1 and status = 'active' and indicator_key = 'requirements_covered'`, [TENANT.alfa]);
    const w = await call(app, 'POST', `/comparison/references/${act.id}/withdraw`, USER.fserra, { rationale: R });
    expect([w.status, w.body.status], j(w)).toEqual([202, 'awaiting_decision']);
    const no = await call(app, 'POST', `/comparison/references/${w.body.id}/decision`, USER.roberto, { decision: 'reject', rationale: R });
    expect([no.status, no.body.status], j(no)).toEqual([200, 'rejected']);
    expect((await sql(`select status from comparison_references where id = $1`, [act.id]))[0].status).toBe('active');
  });

  it('light (Beta): decide il CAIO o Compliance diverso da chi propone', async () => {
    expect((await setRef(USER.marta, { indicatorKey: 'inventory', value: 90 })).status).toBe(201);
    const p = await setRef(USER.marta, { indicatorKey: 'inventory', value: 80 });
    expect(p.status, j(p)).toBe(202);
    const [t] = await sql(`select assignee_id from tasks where id = $1`, [p.body.taskId]);
    expect(t.assignee_id).toBe(USER.anna);
    // un riferimento di Beta non esiste per Alfa
    expect((await call(app, 'POST', `/comparison/references/${p.body.id}/decision`, USER.roberto, { decision: 'approve', rationale: R })).status).toBe(404);
    expect((await call(app, 'POST', `/comparison/references/${p.body.id}/withdraw`, USER.fserra, { rationale: R })).status).toBe(404);
  });
});

describe('database: le regole valgono anche senza il server', () => {
  it('INSERT diretto nelle fotografie dall’utente applicativo → rifiutato; gruppi con persone → rifiutati dalla funzione', async () => {
    const app_ = new pg.Pool({ connectionString: TEST_DB, max: 1 });
    const c = await app_.connect();
    try {
      await c.query('begin');
      await c.query(`select set_config('app.tenant_id', $1, true)`, [TENANT.alfa]);
      await expect(c.query(`insert into comparison_snapshots (tenant_id, period, indicator_key, rules_version, numerator, denominator, by_group, source) values ($1, '2026-Q1', 'inventory', 'x', 1, 2, '{}', 'quarter_end')`, [TENANT.alfa])).rejects.toThrow();
      await c.query('rollback');
      await c.query('begin');
      await c.query(`select set_config('app.tenant_id', $1, true)`, [TENANT.alfa]);
      await expect(
        c.query(`select agh_comparison_snapshot_write('2026-Q1', 'inventory', 'x', 1, 2, $1::jsonb, 'quarter_end')`, [JSON.stringify({ owner: [{ key: 'x', numerator: 1, denominator: 1, systems: 1, owners: 1 }] })]),
      ).rejects.toThrow();
      await c.query('rollback');
      await c.query('begin');
      await c.query(`select set_config('app.tenant_id', $1, true)`, [TENANT.alfa]);
      await expect(
        c.query(`select agh_comparison_snapshot_write('2026-Q1', 'inventory', 'x', 1, 2, $1::jsonb, 'quarter_end')`, [JSON.stringify({ area: [{ key: 'x', numerator: 1, denominator: 1, systems: 1, owners: 1, ownerId: USER.marco }] })]),
      ).rejects.toThrow();
      await c.query('rollback');
      // il riferimento attivo non si «ritira» con un UPDATE, né si approva il proprio abbassamento
      await c.query('begin');
      await c.query(`select set_config('app.tenant_id', $1, true)`, [TENANT.alfa]);
      await expect(c.query(`update comparison_references set status = 'superseded' where tenant_id = $1 and status = 'active'`, [TENANT.alfa])).rejects.toThrow();
      await c.query('rollback');
      await c.query('begin');
      await c.query(`select set_config('app.tenant_id', $1, true)`, [TENANT.alfa]);
      await expect(c.query(`delete from comparison_references where tenant_id = $1`, [TENANT.alfa])).rejects.toThrow();
      await c.query('rollback');
    } finally {
      c.release();
      await app_.end();
    }
  });

  it('giro automatico: l’ultimo giorno del trimestre scrive i cinque indicatori una volta sola, con i conteggi dei gruppi', async () => {
    const at = new Date('2026-12-31T20:00:00Z');
    const first = await withDb(TEST_DB, TENANT.alfa, (tx) => runComparisonSnapshots(tx, TENANT.alfa, at));
    expect(first).toBeGreaterThanOrEqual(5);
    const second = await withDb(TEST_DB, TENANT.alfa, (tx) => runComparisonSnapshots(tx, TENANT.alfa, at));
    expect(second).toBe(0);
    const rows = await sql(`select indicator_key, by_group from comparison_snapshots where tenant_id = $1 and period = '2026-Q4' and source = 'quarter_end'`, [TENANT.alfa]);
    expect(rows.map((r) => r.indicator_key).sort()).toEqual([...INDICATORS].sort());
    const text = JSON.stringify(rows);
    for (const u of await sql(`select id::text from users`)) expect(text.includes(u.id)).toBe(false);
    // un giorno qualunque: nessuna fotografia nuova
    expect(await withDb(TEST_DB, TENANT.alfa, (tx) => runComparisonSnapshots(tx, TENANT.alfa, new Date('2026-12-15T10:00:00Z')))).toBe(0);
  });
});
